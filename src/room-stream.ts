import { maxBacklog, maxDelta, type Stream } from "./live-stream.ts";
import { untilAborted } from "./abortable-wait.ts";

type Sink = Awaited<ReturnType<Stream>>;
type Speaker = { signal: AbortSignal; failed(): void; buffered: number };
type Turn = {
  speaker: Speaker; chunks: Buffer[]; done: boolean;
  idle?: ReturnType<typeof setTimeout>;
};

// The bot can publish just one microphone. Keep consent and cancellation local
// to each producer, and never interleave PCM from concurrent responses.
export function roomStream(open: Stream): Stream {
  let room: ReturnType<typeof publication> | undefined;
  function publication() {
    const lifetime = new AbortController();
    const speakers = new Set<Speaker>();
    const turns: Turn[] = [];
    let sink: Sink | undefined;
    function close() {
      if (lifetime.signal.aborted) return;
      room = undefined;
      lifetime.abort();
      for (const turn of turns) clearTimeout(turn.idle);
      turns.length = 0;
      for (const speaker of [...speakers]) speaker.failed();
    }
    const ready = Promise.resolve().then(() => open(lifetime.signal, close))
      .then(output => { sink = output; }, close);

    function advance() {
      const first = turns[0];
      if (!first || !sink) return;
      for (const chunk of first.chunks) {
        first.speaker.buffered -= chunk.length;
        sink.write(chunk);
      }
      first.chunks = [];
      if (first.done) {
        void Promise.resolve(sink.drain?.()).then(() => {
          if (turns[0] !== first) return; // cleared while draining
          turns.shift();
          advance();
        }).catch(close);
      }
    }
    function finish(turn?: Turn) {
      if (!turn || turn.done) return;
      clearTimeout(turn.idle);
      turn.done = true;
      if (turns[0] === turn) advance();
    }
    async function attach(speaker: Speaker): Promise<Sink> {
      const { signal, failed } = speaker;
      let current: Turn | undefined;
      speakers.add(speaker);
      function clear() {
        current = undefined;
        const playing = turns[0]?.speaker === speaker;
        for (let i = turns.length - 1; i >= 0; i--) {
          const turn = turns[i];
          if (turn.speaker !== speaker) continue;
          clearTimeout(turn.idle);
          for (const chunk of turn.chunks) speaker.buffered -= chunk.length;
          turns.splice(i, 1);
        }
        if (playing) {
          sink?.clear();
          advance();
        }
      }
      signal.addEventListener("abort", () => {
        speakers.delete(speaker);
        clear();
        if (!speakers.size) close();
      }, { once: true });
      await untilAborted(signal, () => ready);
      signal.throwIfAborted();
      lifetime.signal.throwIfAborted();
      return {
        clear,
        endTurn() { finish(current); },
        write(pcm, audible) {
          if (signal.aborted || lifetime.signal.aborted || !pcm.length) return;
          if (pcm.length % 2 || pcm.length > maxDelta) return failed();
          // For providers without an audibility hint at least ignore digital
          // silence. Keep internal gaps, but do not grant or renew the floor.
          const quiet = audible === false || (audible === undefined && !pcm.some(sample => sample !== 0));
          if (quiet && (!current || current.done)) return;
          const playing = turns[0]?.speaker === speaker ? sink?.queuedBytes ?? 0 : 0;
          if (speaker.buffered + playing + pcm.length > maxBacklog) return failed();
          if (!current || current.done) {
            current = { speaker, chunks: [], done: false };
            turns.push(current);
          }
          // Not all providers emit response.done. Release the floor after a
          // quiet gap as well, but always drain captured samples first.
          const turn = current;
          if (!quiet) {
            if (turn.idle) turn.idle.refresh();
            else turn.idle = setTimeout(() => finish(turn), 1000);
          }
          if (turn === turns[0]) sink!.write(pcm);
          else {
            turn.chunks.push(Buffer.from(pcm));
            speaker.buffered += pcm.length;
          }
        },
      };
    }
    return { attach };
  }
  return (signal, failed) => {
    signal.throwIfAborted();
    room ??= publication();
    return room.attach({ signal, failed, buffered: 0 });
  };
}
