// OpenClaw 2026.12.14 ships these runtime entry points without .d.ts files.
// Reuse the public SDK types and describe only the remaining calls used here.
declare module "openclaw/plugin-sdk/keyed-async-queue" {
  export function enqueueKeyedTask<T>(params: {
    tails: Map<string, Promise<void>>;
    keys: readonly string[];
    signal?: AbortSignal;
    task: () => Promise<T>;
  }): Promise<T>;
}

declare module "openclaw/plugin-sdk/channel-mention-gating" {
  export { buildMentionRegexes, resolveInboundMentionDecision } from "openclaw/plugin-sdk/channel-inbound";
}

declare module "openclaw/plugin-sdk/tts-runtime" {
  import { resolveTtsConfig } from "openclaw/plugin-sdk/agent-runtime";
  export { resolveTtsConfig, resolveTtsPrefsPathAsync } from "openclaw/plugin-sdk/agent-runtime";
  export function getTtsMaxLength(prefsPath: string): number;
  export function synthesizeSpeech(params: {
    cfg: import("openclaw/plugin-sdk/account-core").OpenClawConfig;
    text: string; agentId?: string; accountId?: string; channel?: string; timeoutMs?: number;
  }): Promise<{ success: boolean; audioBuffer?: Buffer }>;
  export function resolveTtsAutoMode(params: {
    config: ReturnType<typeof resolveTtsConfig>;
    prefsPath: string;
    sessionAuto?: string;
  }): "off" | "always" | "inbound" | "tagged";
}

declare module "openclaw/plugin-sdk/outbound-media" {
  import type { OpenClawConfig } from "openclaw/plugin-sdk/account-core";
  import type { buildOutboundMediaLoadOptions, OutboundMediaAccess } from "openclaw/plugin-sdk/media-runtime";
  export type OutboundMediaLoadOptions = NonNullable<Parameters<typeof buildOutboundMediaLoadOptions>[0]>;
  export function resolveOutboundMediaAccessForConfig(cfg: OpenClawConfig): OutboundMediaAccess;
  export function loadOutboundMediaFromUrl(url: string, options: OutboundMediaLoadOptions):
    Promise<{ buffer: Buffer; fileName?: string; contentType?: string }>;
}

declare module "openclaw/plugin-sdk/retry-runtime" {
  export function parseRetryAfterHeaderSeconds(value?: string | null): number | undefined;
}

declare module "openclaw/plugin-sdk/process-runtime" {
  export function runCommandBuffered(argv: string[], options: {
    maxOutputBytes: number;
    discardOutput: { stderr: boolean };
    signal: AbortSignal;
    timeoutMs: number;
  }): Promise<{ termination: string; code: number | null; error?: Error; stdout: Buffer }>;
}

declare module "openclaw/plugin-sdk/approval-reaction-runtime" {
  type Decision = "allow-once" | "allow-always" | "deny";
  type Choices = { allowedDecisions: readonly Decision[] };
  export function listApprovalReactionBindings(params: Choices):
    { decision: Decision; emoji: string; label: string }[];
  export function buildApprovalReactionHint(params: Choices): string | null;
  export function resolveApprovalReactionDecision(params: Choices & { reactionKey: string }):
    { decision: Decision; normalizedEmoji: string } | null;
}

declare module "openclaw/plugin-sdk/gateway-config-runtime" {
  import type { OpenClawConfig } from "openclaw/plugin-sdk/account-core";
  export function resolveGatewayPort(cfg?: OpenClawConfig, env?: NodeJS.ProcessEnv): number;
}

declare module "openclaw/plugin-sdk/text-utility-runtime" {
  export function truncateUtf16Safe(text: string, limit: number): string;
}

declare module "openclaw/plugin-sdk/json-schema-runtime" {
  export function validateJsonSchemaValue(params: {
    schema: Record<string, unknown> | boolean; value: unknown;
  }): { ok: boolean };
}
