import type { WebSocketManager } from "@fluxerjs/ws";

type GatewayPresence = NonNullable<ConstructorParameters<typeof WebSocketManager>[0]["presence"]>;
export type FluxerPresence = { status: GatewayPresence["status"]; activity?: string };

function validActivity(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && value.trim().length > 0 &&
    !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

export function validPresence(value: unknown): value is FluxerPresence {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { status, activity } = value as Record<string, unknown>;
  return Object.keys(value).every(key => key === "status" || key === "activity") &&
    (status === "online" || status === "idle" || status === "dnd" || status === "invisible") &&
    (activity === undefined || validActivity(activity));
}

// Only the host's trusted action context can authorize a public, account-wide change.
// Never infer activity from message text, conversation metadata or the calling session.
export function parsePresenceAction(ctx: {
  senderIsOwner?: boolean; params: Record<string, unknown>;
}): FluxerPresence | undefined {
  if (ctx.senderIsOwner !== true) throw new Error("Fluxer set-presence requires an owner");
  const { status, activityType, activityState, activityName, activityUrl } = ctx.params;
  if (activityName !== undefined || activityUrl !== undefined ||
      (activityType !== undefined && (activityType !== "custom" || activityState === undefined))) {
    throw new Error("Fluxer supports only custom activity text in activityState");
  }
  if (status === "default" && activityState === undefined) return undefined;
  const presence = activityState === undefined ? { status } : { status, activity: activityState };
  if (!validPresence(presence)) {
    throw new Error("Expected a Fluxer status and optional single-line public activity (1–128 characters)");
  }
  return presence;
}

// Gateway opcode 3 consumes custom_status for bots, not the SDK's compatibility activities array.
// Omission retains the previous text; a status-only update must explicitly clear it.
export function gatewayPresence(value: FluxerPresence): GatewayPresence {
  if (!validPresence(value)) throw new Error("Invalid Fluxer presence");
  return { status: value.status, custom_status: value.activity === undefined ? null : { text: value.activity } };
}
