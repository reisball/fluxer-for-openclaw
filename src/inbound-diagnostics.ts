import type { FailureReason } from "./failure.ts";
import type { FluxerMessage } from "./transport.ts";

export type InboundStage = "queue" | "admission" | "stop" | "routing" | "sender" | "command" |
  "voice_input" | "voice_download" | "voice_transcription" | "attachments" | "context" |
  "preparation" | "dispatch" | "delivery" | "cleanup";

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
