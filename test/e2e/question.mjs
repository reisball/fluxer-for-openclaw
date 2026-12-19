import { client, tag, until, requireReady } from './client.mjs';
import assert from 'node:assert/strict';
export function isQuestion(text, nonce) {
    if (!/^QA[0-9a-f]{12}$/.test(nonce) || typeof text !== 'string')
        return false;
    const lines = text.split('\n').map(s => s.trim());
    const numbered = lines.filter(x => /^(?:[1-9]️?⃣|🔟|[0-9]+[.)])/.test(x));
    return text.includes('Obst ' + nonce + '?') && numbered.length === 2 &&
        /^(?:1️⃣|1[.)]) Apfel$/.test(numbered[0]) && /^(?:2️⃣|2[.)]) Birne$/.test(numbered[1]) &&
        text.endsWith('Tap 1️⃣ 2️⃣ below or use Reply to answer in text.') && !/approve|approval|exec|allow.once|deny/i.test(text);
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
    const confirmation = await c.react(t.reply, '2️⃣', s => s === nonce + ' Birne', nonce);
    return { input: t.input, reply: t.reply.id, confirmation };
}
