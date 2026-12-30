import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { registerScreencast } from "../src/share-screencast.ts";

for (const mode of ["close", "lost", "denied", "late"]) {
  test("caller-bound screencast: " + mode, { timeout: 3000 }, async () => {
    const lifetime = new AbortController();
    const disconnected = Promise.withResolvers<void>();
    let handler, params, count = 0, lost = 0;
    const replies = [];
    const respond = (...args) => { replies.push(args); };
    const hold = registerScreencast({
      registerGatewayMethod(name, run, opts) {
        assert.equal(name, "fluxer-for-openclaw.screencast");
        assert.deepEqual(opts, { scope: "operator.admin" });
        handler = run;
      },
    }, async (name, opts, args, authority) => {
      assert.equal(name, "fluxer-for-openclaw.screencast");
      assert.deepEqual(Object.keys(args), ["id"]);
      assert.deepEqual(authority.scopes, ["operator.admin"]);
      assert.equal(authority.signal, lifetime.signal);
      assert.ok(opts.timeoutMs > 30 * 60_000);
      params = args;
      if (mode === "late") await disconnected.promise;
      return Promise.race([handler({ params, respond }), disconnected.promise]);
    }, async (name, request) => {
      count++;
      assert.equal(name, "browser.request");
      assert.equal(request.path, "/screencast");
      assert.deepEqual(request.body, { targetId: "owned-tab", maxWidth: 1920, maxHeight: 1080, quality: 90 });
      assert.equal(request.target, "host");
      assert.equal(request.query.profile, "openclaw");
      return mode === "denied" ? { ok: false } : { ok: true, payload: "local-only" };
    });
    const ticket = hold({ targetId: "owned-tab", maxWidth: 1920, maxHeight: 1080, quality: 90 }, lifetime.signal, () => {}, () => { lost++; lifetime.abort(); });
    if (mode === "late") {
      lifetime.abort();
      disconnected.resolve();
      await assert.rejects(ticket);
    } else if (mode === "denied") await assert.rejects(ticket);
    else {
      assert.equal(await ticket, "local-only");
      assert.equal(replies.length, 0);
      await handler({ params, respond });
      assert.equal(replies[0][0], false);
      if (mode === "lost") disconnected.resolve();
      else lifetime.abort();
    }
    await setImmediate();
    assert.equal(count, mode === "late" ? 0 : 1);
    assert.equal(lost, Number(mode === "lost" || mode === "denied"));
    assert.doesNotMatch(JSON.stringify(replies), /local-only|owned-tab/);
  });
}
