import { readFileSync } from "node:fs";
const millis = id => Number(BigInt(id) >> 22n) + 1420070400000;
// Only the specific QA exchange, between the two server snowflakes. Never
// export the conversation, call arguments, outputs or model information.
export function prove(history, row, sessionKey) {
    const { input, reply, nonce } = row;
    if (!sessionKey || history.sessionKey !== sessionKey || row.name !== "off" || row.status !== "BLOCKED" ||
        row.step !== "tool-evidence" || !/^QA[0-9a-f]{12}$/.test(nonce) ||
        ![input, reply].every(x => typeof x === "string" && /^\d{19}$/.test(x)))
        return false;
    const from = millis(input), to = millis(reply);
    if (to <= from || to - from > 70000)
        return false;
    const events = history.messages.filter(x => x.timestamp >= from && x.timestamp <= to);
    const user = events[0], last = events.at(-1);
    if (events.length !== 11 || user.role !== 'user' || typeof user.content !== 'string' ||
        !user.content.trim().endsWith('Nutze dreimal nur session_status ohne Details wiederzugeben. Antworte nur mit ' + nonce) ||
        last.role !== 'assistant' || last.stopReason !== 'stop' || last.content?.length !== 1 ||
        last.content[0].type !== 'text' || last.content[0].text.trim() !== nonce)
        return false;
    const ids = new Set(), runs = new Set();
    for (let i = 1; i < 10; i += 3) {
        const [a, b, c] = events.slice(i, i + 3);
        const call = a.content?.[0], nested = b.content?.[0], result = b.content?.[1];
        if (a.role !== 'assistant' || a.stopReason !== 'toolUse' || a.content.length !== 1 ||
            call?.type !== 'toolCall' || call.name !== 'dispatch_action' || call.arguments?.id !== 'session_status' ||
            b.role !== 'custom' || !b.runId || b.content?.length !== 2 ||
            nested?.type !== 'toolCall' || nested.name !== 'session_status' || nested.parentToolCallId !== call.id ||
            result?.type !== 'toolResult' || result.toolName !== 'session_status' || result.toolCallId !== nested.id ||
            result.parentToolCallId !== call.id || result.isError !== false ||
            c.role !== 'toolResult' || c.toolName !== 'dispatch_action' || c.toolCallId !== call.id || c.isError !== false)
            return false;
        runs.add(b.runId);
        ids.add(call.id);
        ids.add(nested.id);
    }
    return runs.size === 1 && ids.size === 6 && Array.from(ids).every(x => typeof x === 'string' && x.length > 0);
}
if (import.meta.main) {
    let ok = false, row;
    try {
        const [report, key] = process.argv.slice(2);
        const rows = readFileSync(report, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const candidates = rows.filter(r => r.name === 'off');
        row = candidates[0];
        ok = candidates.length === 1 && rows.at(-1)?.name === 'result' && rows.at(-1).status === 'BLOCKED' &&
            prove(JSON.parse(readFileSync(0, 'utf8')), row, key);
    }
    catch { /* Never expose history or malformed input. */ }
    console.log(JSON.stringify({ name: "off", ...(ok ? { input: row.input, reply: row.reply } : {}), source: "gateway+browser", status: ok ? "PASS" : "BLOCKED", successfulSessionStatus: ok ? 3 : null }));
    if (!ok)
        process.exitCode = 2;
}
