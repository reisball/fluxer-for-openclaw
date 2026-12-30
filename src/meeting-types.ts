import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";

// Derive these contracts from the public, typed registration API. Some SDK
// builds ship the transcripts runtime subpath without its own declaration.
export type TranscriptSourceProvider = Parameters<OpenClawPluginApi["registerTranscriptSourceProvider"]>[0];
export type TranscriptStartRequest = Parameters<NonNullable<TranscriptSourceProvider["start"]>>[0];
export type TranscriptOccupancyWatchRequest = Parameters<NonNullable<TranscriptSourceProvider["watchOccupancy"]>>[0];
