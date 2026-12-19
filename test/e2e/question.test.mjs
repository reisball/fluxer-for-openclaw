import test from 'node:test';
import assert from 'node:assert/strict';
import { isQuestion } from './question.mjs';
test('bind only the exact synthetic choice and reject approval prompts', () => {
    const token = 'QA0123456789ab';
    const text = 'Obst ' + token + '?\n1. Apfel\n2. Birne\nTap 1️⃣ 2️⃣ below or use Reply to answer in text.';
    assert.ok(isQuestion(text, token));
    for (const wrong of ['Exec approval ' + text, text.replace(token, 'QA000000000000'), text.replace('Birne', 'Apfel'), text.replace('Tap', '3. Nein\nTap'), text.replace('1.', '2.')])
        assert.ok(!isQuestion(wrong, token));
});

import { codes } from "./media.mjs";
import { run } from "./run.mjs";
test("separate image and text answers; only numeric evidence in reports", async () => {
  const [image, file] = codes();
  assert.match(image, /^\d{6}$/);
  assert.match(file, /^\d{6}$/);
  assert.notEqual(image, file);
  for (const group of ["question", "media", "off"]) {
    const rows = [];
    const env = { ready: name => name === group, inspect() {}, close() {} };
    assert.equal(await run(env, group, row => rows.push(row), {
      [group]: () => ({ input: "1", reply: "2", text: "private" }),
    }), 0);
    assert.deepEqual(rows.map(row => row.name), [group, "result"]);
    assert.doesNotMatch(JSON.stringify(rows), /private/);
  }
});
