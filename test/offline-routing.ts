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
        [routing]: `
        export function buildAgentSessionKey({agentId, channel, accountId, peer}) {
          const prefix = peer.kind === "direct" ? accountId + ":" : "";
          return "agent:" + agentId + ":" + channel + ":" + prefix + peer.kind + ":" + peer.id;
        }
        export function deriveLastRoutePolicy() { return "session"; }
        `,
        "openclaw/plugin-sdk/reply-payload": `
          export const getReplyPayloadTtsSupplement = () => undefined;
          export const isReplyPayloadTerminalContent = payload => Boolean(payload.text);
        `,
        "openclaw/plugin-sdk/channel-inbound": `
          export const createAcceptedChannelDeliveryResult = ({ results, replyToId }) => ({
            receipt: { parts: results.map(({messageId}) => ({platformMessageId: messageId, replyToId})) },
          });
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
