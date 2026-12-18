import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL('../../', import.meta.url));
const groups = ['chat', 'preview', 'approvals', 'share', 'media', 'manual'];
export function select(paths, added = new Set()) {
  const needed = new Set();
  const reasons = {};
  for (const p of paths) {
    if (/^(docs\/|test\/|spikes\/|\.github\/|(?:CHANGELOG|CONTRIBUTING|README)\.md$)/.test(p))
      continue;
    let tests = groups;
    if (added.has(p))
      tests = groups;
    else if (/^src\/share-[^/]+\.ts$/.test(p))
      tests = ['share'];
    else if (/^src\/approval(s|-reactions)\.ts$/.test(p))
      tests = ['approvals'];
    else if (p === 'src/status-card.ts')
      tests = ['chat', 'preview', 'approvals'];
    else if (p === 'src/markdown-chunks.ts')
      tests = ['chat', 'preview', 'media'];
    else if (p === 'src/reaction-engine.ts')
      tests = ['chat', 'approvals'];
    else if (/^src\/reaction-menu(?:-[^/]+)?\.ts$/.test(p))
      tests = ['chat'];
    else if (/^src\/(progress-draft|tool-status-icons)\.ts$/.test(p))
      tests = ['chat', 'preview'];
    else if (/^src\/(attachment-|inbound-attachments|inbound-voice|outbound-attachment|outbound-voice|voice-|stickers)/.test(p))
      tests = ['media'];
    for (const name of tests) {
      needed.add(name);
      (reasons[name] ??= []).push(p);
    }
  }
  // Chat starts with the same echo as smoke.
  const run = [needed.has('chat') ? 'chat' : 'smoke', ...(needed.has('preview') ? ['preview'] : [])];
  return { run, pending: groups.filter(g => needed.has(g) && !run.includes(g)), reasons };
}
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd();
export function versionOnly(before, after) {
  const norm = doc => {
    const copy = structuredClone(doc);
    delete copy.version;
    if (copy.packages?.[""])
      delete copy.packages[""].version;
    return copy;
  };
  return isDeepStrictEqual(norm(before), norm(after));
}
export function plan() {
  const repo = 'reisball/fluxer-for-openclaw';
  const release = execFileSync('gh', ['api', 'repos/' + repo + '/releases/latest', '--jq', '.tag_name'], { encoding: 'utf8' }).trim();
  if (!/^v\d+\.\d+\.\d+$/.test(release))
    throw Error('Missing stable release');
  const tag = 'refs/tags/' + release;
  const base = git('rev-parse', '--verify', tag + '^{commit}');
  const tip = git('rev-parse', 'HEAD');
  const remote = git('ls-remote', 'origin', tag, tag + '^{}').split('\n').at(-1).split('\t')[0];
  if (base !== remote || git('status', '--porcelain'))
    throw Error('Verify release tag or checkout');
  git('merge-base', '--is-ancestor', base, tip);
  const paths = git('diff', '--no-renames', '--name-only', '-z', base, tip).split('\0').filter(Boolean);
  const relevant = paths.filter(path => {
    if (!['package.json', 'package-lock.json'].includes(path))
      return true;
    const read = ref => JSON.parse(git('show', ref + ':' + path));
    return !versionOnly(read(base), read(tip));
  });
  const added = new Set(git('diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', base, tip).split('\0'));
  return { release, base, tip, ...select(relevant, added) };
}
