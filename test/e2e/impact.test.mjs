import test from 'node:test';
import assert from 'node:assert/strict';
import { select } from './impact.mjs';
import { isDM } from './cases.mjs';
for (const [paths, run, pending] of [
  [['docs/media.md', 'test/share.test.ts'], ['smoke'], []],
  [['src/markdown-chunks.ts'], ['chat', 'preview'], ['media']],
  [['src/share-tool.ts'], ['smoke'], ['share']],
  [['src/approval-reactions.ts'], ['smoke'], ['approvals']],
  [['src/reaction-menu.ts'], ['chat'], []],
  [['src/reaction-engine.ts'], ['chat'], ['approvals']],
  [['src/status-card.ts', 'src/share-media.ts'], ['chat', 'preview'], ['approvals', 'share']],
  [['src/outbound-voice.ts'], ['smoke'], ['media']],
  [['src/transport.ts'], ['chat', 'preview'], ['approvals', 'share', 'media', 'manual']],
  [['unknown'], ['chat', 'preview'], ['approvals', 'share', 'media', 'manual']]
])
  test(paths.join(','), () => { const p = select(paths); assert.deepEqual(p.run, run); assert.deepEqual(p.pending, pending); });
test('DM accepts just the expected nonce and optional zero-call footer', () => {
  for (const s of ['QA', 'QA\n\n 00:01 · 0 calls'])
    assert.ok(isDM(s, 'QA'));
  for (const s of ['QA2', 'QA\n\n 00:01 · 1 calls', 'QA\n\n 00:01 · 0 calls extra'])
    assert.ok(!isDM(s, 'QA'));
});
import { versionOnly } from './impact.mjs';
test('version bump is not dependency drift', () => {
  const a = { version: '1', packages: { '': { version: '1' }, ws: { version: '1' } } };
  const b = { version: '2', packages: { '': { version: '2' }, ws: { version: '1' } } };
  assert.ok(versionOnly(a, b));
  b.packages.ws.version = '2';
  assert.ok(!versionOnly(a, b));
});
test('new runtime files cannot silently narrow scope', () => {
  assert.ok(select(['src/reaction-menu-preview.ts'], new Set(['src/reaction-menu-preview.ts'])).run.includes('preview'));
});
