import { client, tag, until, requireReady } from './client.mjs';
import assert from 'node:assert/strict';
export function isQuestion(text, nonce) {
    if (!/^QA[0-9a-f]{12}$/.test(nonce) || typeof text !== 'string')
        return false;
    const lines = text.split('\n').map(s => s.trim());
    const numbered = lines.filter(x => /^(?:[1-9]️?⃣|🔟|[0-9]+[.)])/.test(x));
    return text.includes('Obst ' + nonce + '?') && numbered.length === 2 &&
        /^(?:1️⃣|1[.)]) Apfel$/.test(numbered[0]) && /^(?:2️⃣|2[.)]) Birne$/.test(numbered[1]) &&
        text.endsWith('Tap 1️⃣ 2️⃣ below or type your answer here. Mention me if required.') && !/approve|approval|exec|allow.once|deny/i.test(text);
}
export async function question(env) {
    const c = await client(env, 'commands'), nonce = tag();
    const prompt = 'QA-Test ' + nonce + ': Stelle mit ask_user eine einzelne Einfachauswahl. Frage exakt „Obst ' + nonce + '?“ mit den zwei Optionen „Apfel“ und „Birne“ in dieser Reihenfolge, ohne Beschreibungen oder Empfehlung. Kein weiteres Werkzeug. Nach der Auswahl antworte ausschließlich mit ' + nonce + ' gefolgt von einem Leerzeichen und dem gewählten Obst.';
    const t = await c.send(prompt, { done: s => s.includes(nonce) && s.includes('Birne') });
    return choose(env, c, t, nonce);
}
export async function choose(env, c, t, nonce) {
    requireReady(t.reply.text.includes('Obst ' + nonce + '?'));
    const el = c.article(t.reply.id);
    await until(async () => (await env.numbers(el)).length === 2, 10000);
    assert.deepEqual(await env.numbers(el), ['1️⃣', '2️⃣']);
    requireReady(await el.getAttribute("id") === "chat-messages-" + c.channel + "-" + t.reply.id);
    const content = row => row.locator('[class*=messageContent] [class*=markup]').innerText();
    const original = c.article(t.input);
    const sent = await content(original);
    const expected = nonce + ' Birne';
    const confirmation = await c.react(t.reply, '2️⃣', s => s === expected, nonce);
    await el.waitFor({ state: 'detached' });
    await c.guard();

    // A missing DOM row alone can mean virtualization or a cached view.
    // Require fresh history spanning the original input and the accepted answer.
    const endpoint = env.origin + '/api/v1/channels/' + c.channel + '/messages?';
    const [response] = await Promise.all([
        c.page.waitForResponse(r => r.url().startsWith(endpoint) && r.request().method() === 'GET' && r.ok()),
        c.page.reload(),
    ]);
    const turn = (await response.json()).filter(m => BigInt(m.id) >= BigInt(t.input));
    assert.equal(turn.length, 2);
    const input = turn.find(m => m.id === t.input);
    const answer = turn.find(m => m.id === confirmation);
    assert.ok(input?.channel_id === c.channel && input.author?.id === c.user && input.content?.includes(nonce));
    assert.ok(answer?.channel_id === c.channel && answer.author?.id === env.bot.id && answer.content === expected);
    assert.equal(answer.message_reference?.channel_id, c.channel);
    assert.equal(answer.message_reference?.message_id, t.input);

    const final = c.article(confirmation);
    await original.waitFor();
    await final.waitFor();
    await c.guard();
    assert.equal(await el.count(), 0);
    const articles = c.page.locator('[id^="chat-messages-' + c.channel + '-"]:is(article,[role=article])');
    const ids = await articles.evaluateAll(list => list.map(a => a.id.split('-').at(-1)));
    assert.deepEqual(ids.filter(id => BigInt(id) >= BigInt(t.input)), [t.input, confirmation]);
    assert.equal(await env.author(original), c.user);
    assert.equal(await env.author(final), env.bot.id);
    assert.equal(await env.replyTarget(final), t.input);
    assert.ok(sent.includes(nonce) && await content(original) === sent);
    assert.equal((await content(final)).replace(/\s*\(bearbeitet\)\s*$/, '').trim(), expected);
    return { input: t.input, reply: t.reply.id, confirmation };
}
