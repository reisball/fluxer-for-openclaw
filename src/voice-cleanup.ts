import { rm } from "node:fs/promises";

export async function cleanupVoiceDirectory(dir: string) {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // Cleanup must neither replace the audio outcome nor expose the private path.
    process.emitWarning("Could not remove Fluxer voice temporary directory", { code: "FLUXER_VOICE_CLEANUP_FAILED" });
  }
}
