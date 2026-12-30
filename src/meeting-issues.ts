import type { RunMediaUnderstandingFileResult } from "openclaw/plugin-sdk/media-understanding-runtime";
import { failureReason } from "./failure.ts";

// Room messages are fixed text. Never include a provider's exception, a
// participant's identity, a transcript or a server response in diagnostics.
export const meetingIssues = {
  scope: "Transcription blocked by OpenClaw policy.",
  disabled: "Audio transcription is disabled.",
  "no-model": "No transcription model available.",
  skipped: "OpenClaw skipped an audio segment.",
  "no-audio": "OpenClaw received no audio for a segment.",
  recognition: "Speech recognition failed. Segment missing.",
  timeout: "Transcription timed out. Segment missing.",
  network: "Transcription connection failed. Segment missing.",
  busy: "Transcription busy. Segment skipped.",
  participant: "Could not verify a participant. Microphone skipped.",
  microphones: "Microphone limit reached. Participant skipped.",
  microphone: "Could not open a participant's microphone.",
  backlog: "Transcription queue full. Audio skipped.",
  unfinished: "Transcription timed out at stop. Some segments are missing.",
  interrupted: "Transcription interrupted. Some segments are missing.",
  archive: "Could not save a transcript segment.",
  "archive-timeout": "Archive write timed out. Check the saved transcript.",
  "archive-storage": "Archive storage error. Segment not saved.",
  "chat-full": "Live chat queue full. Some posts were skipped.",
  "chat-denied": "Fluxer denied a chat post. Check bot permissions.",
  "chat-rate": "Fluxer rate-limited a chat post. Check the archive.",
  "chat-timeout": "Live chat delivery timed out. Check the archive.",
  chat: "Live chat delivery failed. Check the archive.",
} as const;

export type MeetingIssue = keyof typeof meetingIssues;
type Decision = NonNullable<RunMediaUnderstandingFileResult["decision"]>;

// The SDK may mark a skipped attachment as no-model even after an
// attempted transcription yielded no speech. Check attempts before inferring.
export function emptyRecognition(decision: Decision): MeetingIssue | undefined {
  const disposition = decision.attachmentDispositions?.[0]?.kind;
  if (decision.outcome === "scope-deny" || disposition === "scope-denied") return "scope";
  if (decision.outcome === "disabled" || disposition === "capability-disabled") return "disabled";
  if (decision.outcome === "no-attachment") return "no-audio";
  if (decision.outcome === "failed") return "recognition";
  if (decision.outcome !== "skipped") return;
  const attempts = decision.attachments?.[0]?.attempts;
  if (attempts?.length) {
    if (attempts.every(a => a.outcome === "skipped" && a.reason === "empty output")) return;
    if (attempts.some(a => a.outcome === "failed")) return "recognition";
  } else if (disposition === "no-model") return "no-model";
  return "skipped";
}

export function chatFailure(error: unknown): MeetingIssue {
  switch (failureReason(error)) {
    case "forbidden": case "permission": return "chat-denied";
    case "rate_limited": return "chat-rate";
    case "timeout": return "chat-timeout";
    default: return "chat";
  }
}
