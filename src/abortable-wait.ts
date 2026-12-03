import { addAbortListener } from "node:events";

// The SDK forwards requestInit.signal to HTTP but its local and host readers
// do not accept it. Stop waiting on an in-flight read without changing its
// authorization or byte limit. A late result must never reach staging.
export async function untilAborted<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () => aborted.reject(signal.reason));
  try {
    return await Promise.race([aborted.promise, run()]);
  } finally {
    listener[Symbol.dispose]();
  }
}
