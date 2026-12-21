import type { Transport } from "./transport.ts";

export type ApprovalState = "approved" | "denied" | "expired" | "cancelled" | "not-approved";
export type ApprovalActivity = (id: string, remainingMs: number, outcome?: ApprovalState, elapsedMs?: number) => void;

export function approvalOutcome(decision: string | null | undefined, terminal?: string | null): ApprovalState {
  if (terminal === "expired" || terminal === "cancelled") return terminal;
  if (decision === "allow-once" || decision === "allow-always") return "approved";
  return decision === "deny" ? "denied" : "cancelled";
}

// Some hosts report cancellations as unattributed denials. Don't imply
// someone explicitly rejected the request when the reason is unknown.
export function forwardedOutcome(event: { decision?: string | null }): ApprovalState {
  const terminal = "terminalStatus" in event && typeof event.terminalStatus === "string" ? event.terminalStatus : undefined;
  const resolver = "resolvedBy" in event ? event.resolvedBy : undefined;
  if (event.decision === "deny" && !terminal && (!resolver || resolver === "storage-error")) return "not-approved";
  return approvalOutcome(event.decision, terminal);
}

// A competing decision can win while a reaction is in flight. A successful
// RPC alone is not proof that the requested choice won.
export function gatewayOutcome(result: unknown, choice: string): ApprovalState | undefined {
  if (!result || typeof result !== "object") return;
  const reply = result as { applied?: boolean; approval?: { status?: string; decision?: string; reason?: string } };
  const entry = reply.approval;
  if (entry?.status === "pending") return;
  if (entry?.reason === "expired" || entry?.status === "expired") return "expired";
  if (entry?.reason === "cancelled" || entry?.status === "cancelled") return "cancelled";
  if (entry?.decision) return approvalOutcome(entry.decision);
  if (entry?.status === "allowed") return "approved";
  if (entry?.status === "denied") return "denied";
  if (reply.applied === true) return approvalOutcome(choice);
}

// Each observer belongs to one admitted turn. Never look up a newer card
// when a delayed receipt or decision for an old prompt arrives.
export function createApprovalActivity(transport: Transport, current: () => boolean, warn: () => void) {
  const turns = new Map<string, { sessionKey: string; notify: ApprovalActivity }>();
  function watch(target: string, sessionKey: string, notify: ApprovalActivity) {
    const turn = { sessionKey, notify };
    turns.set(target, turn);
    return () => { if (turns.get(target) === turn) turns.delete(target); };
  }
  function track(request: { target: string; sessionKey: string; approvalId: string; expiresAtMs: number; createdAtMs?: number },
    expire: () => void) {
    const { target, approvalId, expiresAtMs } = request;
    const turn = turns.get(target);
    const started = request.createdAtMs ?? Date.now();
    const ids = new Set<string>();
    const deadline = performance.now() + expiresAtMs - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    let cleanup = false;
    let active = false;
    const notify = (remaining: number, outcome?: ApprovalState, at = Date.now()) => {
      if (turn && turns.get(target) === turn && turn.sessionKey === request.sessionKey && current()) {
        turn.notify(approvalId, remaining, outcome, Math.max(0, at - started));
      }
    };
    function tick() {
      if (ended || transport.signal.aborted) return;
      const left = Math.min(deadline - performance.now(), expiresAtMs - Date.now());
      if (left <= 0) return expire();
      if (active) notify(left);
      timer = setTimeout(tick, Math.min(5000, Math.ceil(left)));
      timer.unref?.();
    }
    function remove(id: string) {
      if (current() && !transport.signal.aborted) void transport.deleteMessage?.(target, id).catch(warn);
    }
    function finish(outcome?: ApprovalState, at?: number) {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (!outcome) return;
      cleanup = true;
      if (active) notify(0, outcome, outcome === "expired" ? expiresAtMs : at);
      for (const id of ids) remove(id);
    }
    timer = setTimeout(tick, Math.min(5000, Math.max(0, expiresAtMs - Date.now())));
    timer.unref?.();
    return {
      finish,
      receipt(id: string) {
        if (ids.has(id)) return;
        ids.add(id);
        if (ended) {
          if (cleanup) remove(id);
          return;
        }
        if (!active) {
          active = true;
          notify(Math.max(0, expiresAtMs - Date.now()));
        }
      },
    };
  }
  return { watch, track };
}
