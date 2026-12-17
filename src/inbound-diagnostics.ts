import type { FluxerMessage } from "./transport.ts";

export type InboundStage = "queue" | "admission" | "stop" | "routing" | "sender" | "command" |
  "voice_input" | "voice_download" | "voice_transcription" | "attachments" | "context" |
  "preparation" | "dispatch" | "delivery" | "cleanup";

// Never stringify, forward or interpolate a thrown value, including its name
// or code. Providers may include signed URLs, prompts and credentials there.
export function failureReason(error: unknown) {
  try {
    if (error && typeof error === "object") {
      const code: unknown = Object.getOwnPropertyDescriptor(error, "code")?.value;
      switch (code) {
        case "ETIMEDOUT": case "UND_ERR_CONNECT_TIMEOUT": case "UND_ERR_HEADERS_TIMEOUT":
        case "UND_ERR_BODY_TIMEOUT": return "timeout";
        case "ABORT_ERR": return "aborted";
        case "ECONNRESET": case "ECONNREFUSED": case "EAI_AGAIN": case "ENOTFOUND":
        case "ENETUNREACH": case "EPIPE": return "network";
        case "EACCES": case "EPERM": return "permission";
        case "ENOSPC": case "EROFS": case "ENOENT": return "filesystem";
      }
      if (error instanceof DOMException) {
        if (error.name === "TimeoutError") return "timeout";
        if (error.name === "AbortError") return "aborted";
      }
      if (error instanceof TypeError) return "type";
      if (error instanceof SyntaxError) return "syntax";
    }
  } catch { /* An opaque thrown value must not break reporting. */ }
  return "unknown";
}

export type FailureReason = ReturnType<typeof failureReason> | "empty" | "busy" | "unavailable";

// One instance per dequeued item. Only closed categories leave this module.
export class InboundDiagnostic {
  stage: InboundStage = "queue";
  inputKind: "voice" | "attachment" | "sticker" | "text" | "unknown" = "unknown";

  begin(message: FluxerMessage, stage: InboundStage) {
    this.inputKind = message.voiceMessage ? "voice" : message.inboundAttachments ? "attachment" :
      message.stickers?.length ? "sticker" : "text";
    this.stage = stage;
    return this;
  }

  fields(reason: FailureReason, stage = this.stage) {
    return { inputKind: this.inputKind, stage, reason };
  }
}

export type FailureFields = ReturnType<InboundDiagnostic["fields"]>;
