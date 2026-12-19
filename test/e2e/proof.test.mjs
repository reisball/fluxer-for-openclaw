import test from 'node:test';
import assert from 'node:assert/strict';
import { prove } from './proof.mjs';
const nonce = 'QA0123456789ab', t = 1797687193000;
const id = ms => String(BigInt(ms - 1420070400000) << 22n);
const row = { name: 'off', step: 'tool-evidence', status: 'BLOCKED', input: id(t - 100), reply: id(t + 5000), nonce };
const messages = [{ role: 'user', content: 'Nutze dreimal nur session_status ohne Details wiederzugeben. Antworte nur mit ' + nonce }];
for (let i = 1; i <= 3; i++) {
    const p = 'p' + i, sub = 'c' + i;
    messages.push({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', name: 'dispatch_action', id: p, arguments: { id: 'session_status' } }] }, { role: 'custom', runId: 'r', content: [{ type: 'toolCall', name: 'session_status', id: sub, parentToolCallId: p }, { type: 'toolResult', toolName: 'session_status', parentToolCallId: p, toolCallId: sub, isError: false }] }, { role: 'toolResult', toolName: 'dispatch_action', toolCallId: p, isError: false });
}
messages.push({ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: nonce }] });
messages.forEach((m, i) => m.timestamp = t + i);
const h = { sessionKey: 'test-channel', messages };
test('exact successful nested actions for the observed turn only', () => {
    assert.ok(prove(h, row, h.sessionKey));
    for (const change of [{ input: id(t + 1) }, { reply: id(t + 1) }, { nonce: 'QA000000000000' }, { status: 'FAIL' }, { step: 'other' }])
        assert.equal(prove(h, { ...row, ...change }, h.sessionKey), false);
    for (const alter of [x => x.sessionKey = 'old', x => x.messages[2].content[1].isError = true, x => x.messages[1].content[0].arguments.id = 'read',
        x => x.messages[5].runId = 'other', x => x.messages[5].content[0].id = 'c1', x => x.messages[3].isError = true,
        x => x.messages.splice(4, 3, ...x.messages.slice(1, 4)), x => x.messages.pop(), x => x.messages[2].content[0].parentToolCallId = 'other']) {
        const copy = structuredClone(h);
        alter(copy);
        assert.equal(prove(copy, row, h.sessionKey), false);
    }
});
