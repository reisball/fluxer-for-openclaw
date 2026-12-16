import type { ChannelProgressDraftCompositorSnapshot, ChannelStreamingProgressConfig } from "openclaw/plugin-sdk/channel-outbound";
import { clipLiteral, type SummaryOptions } from "./status-summary.ts";
import { messageTextLimit } from "./transport.ts";

export type ProgressSdk = typeof import("openclaw/plugin-sdk/channel-outbound");
type Compositor = ReturnType<ProgressSdk["createChannelProgressDraftCompositor"]>;
type Item = Parameters<Compositor["pushItemEvent"]>[0];
export type AdoptDraft = (draft: { push: (item: Item) => void; retire: () => void }) => boolean;

export function createProgressDraft(sdk: ProgressSdk, params: SummaryOptions, progress: ChannelStreamingProgressConfig,
  legacy: boolean) {
  const { target, transport, replyTo } = params;
  let messageId: string | undefined;
  let lastSent = "";
  let stopped = false;
  let ended = false;
  let broken = false;
  let retained = false;
  let model = "";
  let latest = "";
  let events = Promise.resolve();
  let clearing: Promise<void> | undefined;
  const unavailable = () => stopped || broken || transport.signal.aborted;
  function failed() {
    if (!broken && !transport.signal.aborted) params.onError("status_card_delivery_failed");
    broken = true;
  }

  const draft = sdk.createFinalizableDraftLifecycle<string>({
    state: { stopped: false, final: false },
    throttleMs: 1250,
    coalesceInFlight: true,
    readMessageId: () => messageId,
    clearMessageId: () => { messageId = undefined; lastSent = ""; },
    isValidMessageId: (id): id is string => typeof id === "string" && !!id,
    async sendOrEditStreamMessage(text) {
      if (ended || unavailable() || text === lastSent) return;
      try {
        if (messageId) {
          await transport.editText(target, messageId, text);
          lastSent = text;
        } else {
          await draft.createMessage(
            () => transport.send(target, text, replyTo, { silent: true, singleAttempt: true, signal: AbortSignal.timeout(3000) }),
            id => {
              if (!id) throw new Error("Unconfirmed progress draft");
              messageId = id;
              lastSent = text;
              return true;
            },
          );
        }
      } catch {
        // Do not retry an ambiguous create or let a preview failure fail the reply.
        failed();
      }
    },
    async deleteMessage(id) { if (!transport.signal.aborted) await transport.deleteMessage(target, id); },
    warnPrefix: "Fluxer progress",
    warn: () => { if (!transport.signal.aborted) params.onError("status_card_delete_failed"); },
  });

  // One burst of SDK events can replace or withdraw a row before the first POST.
  // Let the SDK stream loop own subsequent throttling and in-flight writes.
  function publish(text: string) {
    latest = text;
    void events.then(() => {
      if (ended || unavailable() || latest !== text || !text) return;
      draft.update(clipLiteral(model ? "Model: " + model + "\n" + text : text, messageTextLimit));
    }).catch(failed);
  }

  function compose(initialSnapshot?: ChannelProgressDraftCompositorSnapshot) {
    return sdk.createChannelProgressDraftCompositor({
      entry: { streaming: { mode: "progress", progress } },
      mode: "progress", active: true, seed: target, preparedItems: true, showWorkStatus: true,
      initialSnapshot, toolIcons: params.mode !== "plain", compactToolRuns: !legacy,
      commentaryLinePrefix: params.mode === "plain" ? "Progress: " : "💬 ",
      commentaryItalics: false, reasoningGate: false,
      shouldStartNow: line => legacy || (typeof line === "object" && !!line.toolName && line.kind !== "operation-status"),
      update: text => publish(text),
      async deleteCurrent() {
        latest = "";
        await draft.clear();
        if (!unavailable()) draft.reset("discard");
      },
    });
  }

  let compositor = compose();
  function enqueue(work: (current: Compositor) => Promise<unknown>) {
    const current = compositor;
    events = events.then(async () => {
      if (!unavailable() && current === compositor) await work(current);
    }).catch(failed);
    // Staging a preview isn't a channel delivery receipt.
    return false;
  }
  function stop() {
    stopped = true;
    compositor.cancel();
    transport.signal.removeEventListener("abort", stop);
  }
  function clear() {
    if (!clearing) {
      stop();
      clearing = events.then(() => draft.clear()).catch(failed);
    }
    return clearing;
  }
  transport.signal.addEventListener("abort", stop, { once: true });
  return {
    enqueue,
    get retained() { return retained; },
    get visible() { return !!messageId && !unavailable(); },
    setModel(label: string) {
      model = label;
      if (latest) publish(latest);
    },
    end() {
      ended = true;
      compositor.markFinalReplyStarted();
      draft.loop.resetPending();
    },
    async adopt(adopt: AdoptDraft) {
      if (retained || unavailable()) return false;
      await events;
      await draft.loop.waitForInFlight();
      if (!messageId || !lastSent || unavailable()) return false;
      // Core may offer this capability on a waiting final. Only transfer a
      // confirmed Fluxer message. The normal dispatch must then leave it alone.
      const next = compose(compositor.getSnapshot());
      // Adoption can synchronously publish the first child. Buffer it until
      // the owner accepts and the old compositor has been detached.
      const buffered: Item[] = [];
      let retired = false;
      const push = (item: Item) => {
        if (retired) return;
        if (!retained) buffered.push(item);
        else enqueue(async c => {
          if (!c.hasStarted) await c.start();
          await c.pushItemEvent(item);
        });
      };
      try {
        retained = adopt({
          push,
          retire() {
            retired = true;
            if (retained) void clear();
          },
        });
      } finally {
        if (!retained) {
          retired = true;
          next.cancel();
        }
      }
      if (!retained) return false;
      ended = false;
      compositor.cancel();
      compositor = next;
      if (retired) void clear();
      else buffered.forEach(push);
      return true;
    },
    clear,
  };
}
