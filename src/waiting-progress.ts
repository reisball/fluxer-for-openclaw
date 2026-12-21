// A session alone never identifies the owner of a progress message. Only an
// in-process lifecycle start with the host's exec source can resume this card.
type Lifecycle = {
  stream: string; runId: string; sessionKey?: string; agentId?: string;
  execSourceRunId?: string; data: Record<string, unknown>;
};
type Subscribe = (listener: (event: Lifecycle) => void) => () => void;
export type ProgressEvents = { onAgentEvent: Subscribe };
export type ProgressWait = {
  subscribe: Subscribe;
  isWaiting: (data: Record<string, unknown>) => boolean;
  sessionKey: string;
  agentId: string;
};

export async function waitingSupport(events: ProgressEvents | undefined, version: string | undefined) {
  if (!events?.onAgentEvent) return;
  // The pause helper predates the trusted execSourceRunId on lifecycle
  // starts (OpenClaw #215089, first shipped in 2026.12.12-beta.1).
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})(?:[-+].+)?$/.exec(version ?? "");
  if (!match || Number(match[1]) * 10000 + Number(match[2]) * 100 + Number(match[3]) < 20261212) return;
  // Optional SDK entry point. Do not infer yields from tool names, missing
  // replies, or an older host's unclassified end event.
  const path = "openclaw/plugin-sdk/agent-lifecycle";
  const sdk = await import(path).catch(() => undefined);
  if (typeof sdk?.isAgentLifecycleYieldedWaiting !== "function") return;
  return { subscribe: (fn: Parameters<Subscribe>[0]) => events.onAgentEvent(fn),
    isWaiting: sdk.isAgentLifecycleYieldedWaiting as ProgressWait["isWaiting"] };
}

type Draft = {
  showBackgroundStatus: (icon: string, text: string) => Promise<boolean>;
  clear: () => Promise<void>;
};

export function observeWait(binding: ProgressWait, initialId: string, signal: AbortSignal) {
  if (!initialId || signal.aborted) return;
  // A second job may have been started by the original run rather than by
  // its first continuation. Accept each new run once, only between waits.
  const lineage = new Set([initialId]);
  let owner = initialId;
  let state: "initial" | "waiting" | "continuing" = "initial";
  let draft: Draft | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let off: (() => void) | undefined;

  function dispose() {
    clearTimeout(timer);
    signal.removeEventListener("abort", dispose);
    const stop = off;
    off = undefined;
    stop?.();
    const previous = draft;
    draft = undefined;
    if (previous) void previous.clear();
  }

  async function render() {
    if (!draft) return;
    const shown = state === "waiting"
      ? await draft.showBackgroundStatus("⏳", "Waiting for background work…")
      : await draft.showBackgroundStatus("▶️", "Continuing background work…");
    if (!shown) dispose();
  }

  function handle(event: Lifecycle) {
    if (!off || event.stream !== "lifecycle" || !event.runId ||
        event.sessionKey !== binding.sessionKey || (event.agentId && event.agentId !== binding.agentId)) return;
    const { data } = event;
    if (data.phase === "start") {
      if (state !== "waiting" || !event.execSourceRunId ||
          !lineage.has(event.execSourceRunId) || lineage.has(event.runId)) return;
      owner = event.runId;
      lineage.add(owner);
      state = "continuing";
    } else {
      if (event.runId !== owner || data.executionSettled !== true ||
          (data.phase !== "end" && data.phase !== "error")) return;
      if (data.phase === "error" || data.aborted === true || data.error != null || data.timeoutPhase != null ||
          data.status === "cancelled" || data.status === "timed_out" || data.status === "failed") return dispose();
      if (state === "waiting") return;
      if (!binding.isWaiting(data)) return dispose();
      state = "waiting";
    }
    void render();
  }

  try { off = binding.subscribe(handle); } catch { return; }
  signal.addEventListener("abort", dispose, { once: true });
  return {
    dispose,
    async keep(current: Draft) {
      if (!off || signal.aborted || state === "initial") return false;
      draft = current;
      // A missed continuation must not leave a permanent working indicator.
      timer = setTimeout(dispose, 15 * 60_000);
      timer.unref?.();
      await render();
      return true;
    },
  };
}
