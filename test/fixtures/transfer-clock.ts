import type { TestContext } from "node:test";

// Native AbortSignal.timeout uses an internal timer outside Node's mock clock.
export function transferClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  return t.mock.timers;
}
