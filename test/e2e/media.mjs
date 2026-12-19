import { randomInt } from 'node:crypto';
import { client, requireReady, tag, until } from './client.mjs';
export function codes() {
    const random = () => String(randomInt(100000, 1000000));
    const a = random();
    let b = random();
    while (a === b)
        b = random();
    return [a, b];
}
export async function media(env) {
    const c = await client(env, 'media'), p = c.page, nonce = tag(), [image, text] = codes();
    const names = [nonce + '.png', nonce + '.txt'];
    const canvas = await p.evaluate(code => {
        const canvas = globalThis.document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 200;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, 640, 200);
        ctx.fillStyle = 'black';
        ctx.font = 'bold 110px monospace';
        ctx.fillText(code, 110, 140);
        return canvas.toDataURL('image/png').split(',')[1];
    }, image);
    await c.guard();
    await p.getByRole('button', { name: 'Menü öffnen', exact: true }).click();
    const [chooser] = await Promise.all([p.waitForEvent('filechooser', { timeout: 5000 }), p.getByRole('menuitem', { name: 'Datei hochladen', exact: true }).click()]);
    requireReady(chooser.isMultiple());
    await c.guard();
    await chooser.setFiles([{ name: names[0], mimeType: 'image/png', buffer: Buffer.from(canvas, 'base64') }, { name: names[1], mimeType: 'text/plain', buffer: Buffer.from(text) }]);
    await p.getByText(names[1], { exact: true }).first().waitFor({ timeout: 5000 });
    await c.guard();
    const uploads = new Map();
    p.on('response', async (r) => {
        if (r.url() !== env.origin + '/api/v1/channels/' + c.channel + '/messages' || r.request().method() !== 'POST' || !r.ok())
            return;
        try {
            const m = await r.json();
            if (m.channel_id === c.channel && m.author?.id === c.user)
                uploads.set(m.id, m.attachments.map(a => a.filename));
        }
        catch { /* Missing upload evidence fails the check. */ }
    });
    const t = await c.send('Test ' + nonce + ': Lies die sechsstellige Zahl im Bild und die sechsstellige Zahl in der Textdatei. Antworte nur mit Bildzahl, Leerzeichen, Textzahl. Keine weiteren Zeichen.', { done: s => /^\d{6} \d{6}$/.test(s), reload: true });
    const actual = await until(() => uploads.get(t.input), 3000);
    requireReady(actual.length === 2 && names.every(n => actual.includes(n)));
    requireReady(t.reply.text === image + ' ' + text);
    return { input: t.input, reply: t.reply.id };
}
