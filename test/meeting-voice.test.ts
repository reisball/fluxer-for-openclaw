import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { microphone, type CaptureOptions } from "../src/live-voice.ts";

test("a deferred conversation binds its realtime sink only at activation, including during meetings", async () => {
  const sub = new AbortController();
  const pub = { sid: "1", source: 2, kind: 1, setSubscribed() {} };
  const person = { identity: "user_33_one", trackPublications: new Map([["mic", pub]]) };
  const room = Object.assign(new EventEmitter(), { remoteParticipants: new Map([[person.identity, person]]) });
  const rtc = { TrackSource: { SOURCE_MICROPHONE: 2 }, TrackKind: { KIND_AUDIO: 1 },
    AudioStream: class extends ReadableStream {
      constructor() {
        super({ start(c) { c.enqueue({ sampleRate: 48000, channels: 1, data: new Int16Array(480).fill(42) }); } });
      }
    },
  };
  let activate!: () => void;
  const received: number[] = [];
  const options: CaptureOptions = { deferSubscription: subscribe => { activate = subscribe; } };
  const listen = microphone(room as any, rtc as any);
  try {
    listen("33", sub.signal, assert.fail, assert.fail, { meeting: true });
    listen("33", sub.signal, assert.fail, assert.fail, options);
    options.realtimeFrame = data => { received.push(data[0]); };
    activate();
    room.emit("trackSubscribed", {}, pub, person);
    await tick();
    assert.deepEqual(received, [42]);
  } finally { sub.abort(); }
});
