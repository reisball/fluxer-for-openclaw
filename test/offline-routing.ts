// Named accounts always qualify session keys via the SDK. Standalone unit
// tests have no peer; never replace the real implementation in SDK jobs.
import { registerHooks } from "node:module";
import { after } from "node:test";

const routing = "openclaw/plugin-sdk/routing";
try {
  import.meta.resolve(routing);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND" || process.env.OPENCLAW_SDK_ROOT) throw error;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (!context.parentURL?.endsWith("/src/channel.ts")) return next(specifier, context);
      const modules: Record<string, string> = {
        "openclaw/plugin-sdk/keyed-async-queue": `
          export function enqueueKeyedTask({keys, tails, task, signal}) {
            const result = Promise.allSettled(keys.map(key => tails.get(key))).then(() => {
              signal.throwIfAborted();
              return task();
            });
            for (const key of keys) tails.set(key, result);
            const clear = () => { for (const key of keys) if (tails.get(key) === result) tails.delete(key); };
            result.then(clear, clear);
            return result;
          }
        `,
        [routing]: `
        export function buildAgentSessionKey({agentId, channel, accountId, peer, identityLinks}) {
          const linked = peer.kind === "direct" && Object.keys(identityLinks ?? {}).find(k => identityLinks[k].includes(peer.id));
          const prefix = peer.kind === "direct" ? accountId + ":" : "";
          return "agent:" + agentId + ":" + channel + ":" + prefix + peer.kind + ":" + (linked || peer.id);
        }
        export function deriveLastRoutePolicy() { return "session"; }
        `,
        "openclaw/plugin-sdk/reply-payload": `
          export const getReplyPayloadTtsSupplement = () => undefined;
          export const isReplyPayloadTerminalContent = payload => Boolean(payload.text);
        `,
        "openclaw/plugin-sdk/command-auth-native": `
          export function maybeResolveTextAlias(body) {
            return ["/btw", "/side"].includes(body.split(" ")[0]) ? "/btw" : null;
          }
        `,
        "openclaw/plugin-sdk/channel-inbound": `
          // Peerless fixture: the real SDK owns the adoption boundary in all SDK lanes.
          export function createChannelInboundDebouncer({ onFlush }) {
            return { debouncer: { async enqueue(item) {
              const { promise, resolve } = Promise.withResolvers();
              const flush = onFlush([item], ({ lifecycle, dispatch }) => {
                const completion = dispatch({ ...lifecycle, onAdopted: resolve, onDeferred: resolve });
                return { admission: promise, completion };
              });
              await Promise.race([flush.admission, flush.completion]);
            } } };
          }
        `,
        "openclaw/plugin-sdk/channel-outbound": `
          export function bindIngressLifecycleToReplyOptions(lifecycle) {
            return { turnAdoptionLifecycle: { admission: "exclusive", ...lifecycle } };
          }
          // Peerless tests only observe the initial signal. SDK jobs exercise real timers.
          export function createTypingKeepaliveLoop({ onTick }) {
            return { tick: onTick, start() {}, stop() {} };
          }
          export function createMessageReceiptFromOutboundResults({ results, kind, replyToId, threadId }) {
            const parts = results.map(({messageId}) => ({platformMessageId: messageId, kind, replyToId, threadId}));
            return { parts, replyToId, threadId };
          }
          export function createChannelDeliveryAccumulator() {
            const posts = [];
            const result = () => ({
              visibleReplySent: true,
              messageIds: posts.map(post => post.messageId),
              content: posts.map(post => post.text).filter(Boolean).join("\\n"),
              receipt: { ...posts[0]?.receipt, parts: posts.flatMap(post => post.receipt.parts) },
            });
            return {
              get size() { return posts.length; },
              add(post, text) { posts.push({ ...post, text }); },
              result,
              partialError(error) { return Object.assign(error, { deliveryResult: result() }); },
            };
          }
        `,
        "openclaw/plugin-sdk/reply-runtime": `
          export const createReplyReferencePlanner = ({ replyToMode, startId }) => {
            let sent = false;
            return {
              peek: () => replyToMode === "off" || (replyToMode === "first" && sent) ? undefined : startId,
              markSent: () => { sent = true; },
            };
          };
        `,
      };
      const source = modules[specifier];
      if (!source) return next(specifier, context);
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
    },
  });
  after(() => hook.deregister());
}
