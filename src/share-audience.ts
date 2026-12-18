import type { VoiceBehavior } from "./behavior.ts";

export type IsHuman = (userId: string, signal: AbortSignal) => Promise<boolean | undefined>;

// LiveKit reports Fluxer connections, not people. Keep only the current roster;
// several devices belonging to one user need just one Fluxer lookup.
export function watchAudience(bot: string, policy: VoiceBehavior, isHuman: IsHuman,
  signal: AbortSignal, action: (leave: boolean) => void) {
  const { stopShareWhenAlone = true, leaveWhenAlone = false, aloneTimeoutSeconds = 10 } = policy;
  const roster = new Map<string, { human?: boolean; pending: boolean }>();
  let sharing = false, ready = false, unknown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false, lookupGraceEnded = false;

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    expired = lookupGraceEnded = false;
  }
  signal.addEventListener("abort", cancel, { once: true });

  function reconcile() {
    if (signal.aborted || !ready) return;
    const people = [...roster.values()];
    if (people.some(p => p.human)) return cancel();
    // An unresolved identity cannot keep video running indefinitely, but is
    // not evidence that the bot should disconnect from the call.
    const leave = leaveWhenAlone && !unknown && people.every(p => p.human === false);
    const stop = sharing && stopShareWhenAlone;
    const pending = people.some(p => p.pending);
    if (!stop && !leave && !(pending && leaveWhenAlone)) return cancel();
    if (!expired) {
      timer ??= setTimeout(() => {
        timer = undefined;
        expired = true;
        reconcile();
      }, aloneTimeoutSeconds * 1000);
      return;
    }
    // A user returning just before expiry gets one bounded lookup window.
    // Joining bots must not keep extending it with new unresolved requests.
    if (pending && !lookupGraceEnded) {
      timer ??= setTimeout(() => { lookupGraceEnded = true; reconcile(); }, 3000);
      return;
    }
    if (!stop && !leave) return;
    cancel();
    action(leave);
  }

  return {
    participants(identities: Iterable<string>) {
      if (signal.aborted) return;
      const ids = new Set<string>();
      unknown = false;
      for (const identity of identities) {
        const id = /^user_([1-9][0-9]{0,19})_.+$/.exec(identity)?.[1];
        if (!id) unknown = true;
        else if (id !== bot) ids.add(id);
      }
      for (const id of roster.keys()) if (!ids.has(id)) roster.delete(id);
      for (const id of ids) {
        if (roster.has(id)) continue;
        const entry = { human: undefined as boolean | undefined, pending: true };
        roster.set(id, entry);
        void isHuman(id, signal).catch(() => undefined).then(human => {
          if (signal.aborted || roster.get(id) !== entry) return;
          entry.human = human;
          entry.pending = false;
          reconcile();
        });
      }
      reconcile();
    },
    settled(isSharing: boolean) {
      ready = true;
      sharing = isSharing;
      reconcile();
    },
    pause() {
      ready = false;
      cancel();
    },
  };
}
