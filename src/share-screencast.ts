import { randomUUID } from "node:crypto";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";
import { untilAborted } from "./abortable-wait.ts";

type Invoke = typeof import("openclaw/plugin-sdk/agent-harness-runtime").callGatewayTool;
type Dispatch = typeof import("openclaw/plugin-sdk/gateway-method-runtime").dispatchGatewayMethod;
export type ScreenRequest = { targetId: string; maxWidth: number; maxHeight: number; quality: number };
export type Hold = (body: ScreenRequest, lifetime: AbortSignal, check: () => void, lost: () => void) => Promise<unknown>;
const method = "fluxer-for-openclaw.screencast";

// A one-shot browser.request closes its Gateway connection before returning.
// That revokes the viewer. Keep the *same caller* in an authenticated handler
// until video ends. Neither the target nor a viewing ticket crosses this RPC.
export function registerScreencast(api: OpenClawPluginApi, invoke?: Invoke, dispatch?: Dispatch): Hold {
  const waiting = new Map<string, () => Promise<void>>();
  api.registerGatewayMethod(method, async ({ params, respond }) => {
    const id = params.id;
    const run = typeof id === "string" ? waiting.get(id) : undefined;
    if (!run) return respond(false, undefined, { code: "INVALID_REQUEST", message: "No pending share" });
    waiting.delete(id as string);
    try {
      await run();
      respond(true, { closed: true });
    } catch {
      respond(false, undefined, { code: "UNAVAILABLE", message: "Screen capture unavailable" });
    }
  }, { scope: "operator.admin" });

  return async (body, lifetime, check, lost) => {
    const send = invoke ?? (await import("openclaw/plugin-sdk/agent-harness-runtime")).callGatewayTool;
    const route = dispatch ?? (await import("openclaw/plugin-sdk/gateway-method-runtime")).dispatchGatewayMethod;
    const id = randomUUID();
    const ticket = Promise.withResolvers<unknown>();
    const closed = Promise.withResolvers<void>();
    lifetime.throwIfAborted();
    check();
    const close = () => {
      waiting.delete(id);
      closed.resolve();
    };
    lifetime.addEventListener("abort", close, { once: true });
    waiting.set(id, async () => {
      lifetime.throwIfAborted();
      check();
      const reply = await route("browser.request", {
        method: "POST", path: "/screencast", query: { profile: "openclaw" }, target: "host",
        body,
      }, { timeoutMs: 14000 });
      lifetime.throwIfAborted();
      check();
      if (!reply.ok) throw new Error("Screen capture unavailable");
      ticket.resolve(reply.payload);
      await closed.promise;
    });
    function ended() {
      lifetime.removeEventListener("abort", close);
      close();
      ticket.reject(new Error("Screen capture unavailable"));
      if (!lifetime.aborted) lost();
    }
    // The parent call has a 30-minute cap. The request has its own video
    // lifetime, not the 15-second first-frame deadline or a completed turn.
    void send(method, { timeoutMs: 31 * 60_000 }, { id },
      { scopes: ["operator.admin"], signal: lifetime }).then(ended, ended);
    return untilAborted(lifetime, () => ticket.promise);
  };
}
