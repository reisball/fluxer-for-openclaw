// Test-only bridge to native host operations not available through plugin-sdk.
// Match the actual export list rather than hard-coding the packager's hashes
// or short export aliases. Never execute unrelated chunks during discovery.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// These Extended Stable builds share the same route-reply implementation.
// Do not assume that future patches also ignore queued implicit references.
export function ignoresQueuedImplicitReply(version) {
  return ["2026.11.33", "2026.11.34", "2026.11.35", "2026.11.36"].includes(version);
}

export async function nativeFixture(root) {
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const dist = join(root, "dist");
  const files = await readdir(dist);
  return async (chunk, symbol) => {
    const matches = [];
    for (const file of files.filter(f => f.startsWith(chunk + "-") && /^[-\w]{8}\.mjs$/.test(f.slice(chunk.length + 1)))) {
      const source = await readFile(join(dist, file), "utf8");
      const exports = source.match(/\bexport\s*\{([^{}]*)\}\s*;?\s*$/)?.[1];
      for (const entry of exports?.split(",") ?? []) {
        const [name, alias = name] = entry.trim().split(/\s+as\s+/);
        if (name === symbol) matches.push({ file, alias });
      }
    }
    // Some releases also ship a facade exporting the original name.
    const named = matches.filter(m => m.alias === symbol);
    const candidates = named.length ? named : matches;
    if (candidates.length !== 1) throw Error(`OpenClaw ${version}: expected one ${chunk} export for ${symbol}, found ${JSON.stringify(candidates)}`);
    const { file, alias } = candidates[0];
    const value = (await import(pathToFileURL(join(dist, file))))[alias];
    if (value == null) throw Error(`OpenClaw ${version}: missing ${symbol} (${file}#${alias})`);
    return value;
  };
}
