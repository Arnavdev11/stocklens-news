// Worker + Durable Object ledger tests, inside workerd (Miniflare), fully offline. Each test gets isolated storage.
import { env, SELF, runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import * as E from "../../shared/edition.js";
import worker, { ledgerStub } from "../src/index.js";
import { payload, withdrawal, signed, post, readFeed, trusted, day, ITEMS, resetAll } from "./util.js";

beforeEach(resetAll);

const send = async (text, headers) => { const r = await SELF.fetch(post(text, headers)); return { status: r.status, body: await r.json(), headers: r.headers }; };
const ledgerRows = (table) => runInDurableObject(ledgerStub(env), (inst) => inst.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
const feedEditions = async () => { const f = await readFeed(); return f ? JSON.parse(f.text).editions : null; };

describe("publishing", () => {
  it("accepts a signed edition and publishes it as the public feed, wording unchanged", async () => {
    const r = await send(await signed(payload({ sequence: 101 })));
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: "accepted", action: "publish", sequence: 101, published: true, replaced: false });
    const f = await readFeed();
    expect(f.http.contentType).toBe("application/json; charset=utf-8");
    expect(f.http.cacheControl).toBe("public, max-age=60");
    const chk = await E.checkFeedText(f.text, await trusted());
    expect(chk.problems).toEqual([]);
    expect(chk.feed.editions).toHaveLength(1);
    expect(chk.feed.editions[0].payload.items.map((i) => i.text)).toEqual(ITEMS.map((x) => x[1]));
    expect(chk.feed.last_sequence).toBe(101);
    const st = await (await SELF.fetch("https://submit.example/v1/status")).json();
    expect(st).toMatchObject({ state: "ready", last_sequence: 101, pending: false, active_editions: 1, publishing_enabled: true });
    for (const [, text] of ITEMS) expect(JSON.stringify(st)).not.toContain(text);      // status never carries news text
  });

  it("a resend of the same file is safe: acknowledged, nothing changes", async () => {
    const text = await signed(payload({ sequence: 5 }));
    expect((await send(text)).status).toBe(202);
    const before = await readFeed();
    const again = await send(text);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("already_accepted");
    expect((await readFeed()).etag).toBe(before.etag);
    expect(await ledgerRows("log")).toBe(1);
  });

  it("refuses replays, conflicts and identical content", async () => {
    expect((await send(await signed(payload({ sequence: 10 })))).status).toBe(202);
    const older = await send(await signed(payload({ sequence: 9, edition_date: day(1) })));
    expect(older.status).toBe(409); expect(older.body.code).toBe("replay"); expect(older.body.last_sequence).toBe(10);
    const conflict = await send(await signed(payload({ sequence: 10, edition_date: day(2) })));
    expect(conflict.status).toBe(409); expect(conflict.body.code).toBe("conflict");
    const same = await send(await signed(payload({ sequence: 11 })));
    expect(same.status).toBe(409); expect(same.body.code).toBe("duplicate");
    expect((await feedEditions()).map((e) => e.payload.sequence)).toEqual([10]);
  });

  it("a correction for the same date replaces that date's items; other dates stay", async () => {
    await send(await signed(payload({ sequence: 20, edition_date: day(1) })));
    await send(await signed(payload({ sequence: 21 })));
    const fixed = payload({ sequence: 22, document_sha256: "b".repeat(64) });
    fixed.items = [{ category: "order-wins", position: 1, text: "Coal India – Wins 975 MW solar project worth ₹8,000 Cr (corrected)." }];
    const r = await send(await signed(fixed));
    expect(r.status).toBe(202); expect(r.body.replaced).toBe(true);
    const eds = await feedEditions();
    expect(eds.map((e) => e.payload.edition_date)).toEqual([day(0), day(1)]);       // newest first
    expect(eds[0].payload.items.map((i) => i.text)).toEqual(["Coal India – Wins 975 MW solar project worth ₹8,000 Cr (corrected)."]);
    expect(eds[1].payload.items).toHaveLength(ITEMS.length);
  });

  it("a withdrawal removes the date from the feed; withdrawing nothing is refused", async () => {
    await send(await signed(payload({ sequence: 30, edition_date: day(1) })));
    await send(await signed(payload({ sequence: 31 })));
    const w = await send(await signed(withdrawal({ sequence: 32, edition_date: day(1) })));
    expect(w.status).toBe(202); expect(w.body.action).toBe("withdraw");
    expect((await feedEditions()).map((e) => e.payload.edition_date)).toEqual([day(0)]);
    const back = await send(await signed(payload({ sequence: 30, edition_date: day(1) })));
    expect(back.body).toMatchObject({ status: "already_accepted", superseded: true });
    expect((await feedEditions()).map((e) => e.payload.edition_date)).toEqual([day(0)]);
    const none = await send(await signed(withdrawal({ sequence: 33, edition_date: day(5) })));
    expect(none.status).toBe(404); expect(none.body.code).toBe("nothing_to_withdraw");
  });
});

describe("atomic replay protection (the Durable Object decides)", () => {
  it("50 concurrent different editions with the SAME sequence: exactly one is accepted", async () => {
    const stub = ledgerStub(env);
    const texts = await Promise.all(Array.from({ length: 50 }, (_, i) => signed(payload({ sequence: 500, document_sha256: (i.toString(16).padStart(2, "0")).repeat(32) }))));
    const results = await Promise.all(texts.map((t) => stub.submit(t)));
    expect(results.filter((r) => r.code === 202)).toHaveLength(1);
    expect(results.filter((r) => r.body.status === "accepted")).toHaveLength(1);
    expect(results.every((r) => r.code === 202 || r.code === 409 || r.code === 429)).toBe(true);
    expect(await ledgerRows("log")).toBe(1);
  });

  it("50 concurrent copies of ONE edition: accepted once, the rest acknowledged", async () => {
    const stub = ledgerStub(env), text = await signed(payload({ sequence: 600 }));
    const results = await Promise.all(Array.from({ length: 50 }, () => stub.submit(text)));
    expect(results.filter((r) => r.body.status === "accepted")).toHaveLength(1);
    expect(results.filter((r) => r.body.status === "already_accepted")).toHaveLength(49);
    expect((await feedEditions()).map((e) => e.payload.sequence)).toEqual([600]);
  });

  it("concurrent increasing sequences all land, and the feed ends at the highest", async () => {
    const stub = ledgerStub(env);
    const texts = await Promise.all([1, 2, 3, 4, 5].map((n) => signed(payload({ sequence: 700 + n, edition_date: day(n), document_sha256: String(n).repeat(64) }))));
    const results = await Promise.all(texts.map((t) => stub.submit(t)));
    // whichever order they arrive in, a lower one arriving after a higher one is a replay; at least the highest is accepted
    const accepted = results.filter((r) => r.code === 202).map((r) => r.body.sequence);
    expect(accepted).toContain(705);
    const f = JSON.parse((await readFeed()).text);
    expect(f.last_sequence).toBe(705);
    expect(f.feed_version).toBe(accepted.length);
  });
});

describe("refused before the ledger", () => {
  it("bad signature, untrusted key, broken structure and stale signing are refused; the ledger is untouched", async () => {
    const good = await signed(payload({ sequence: 40 }));
    const tampered = good.replace("₹8,000 Cr.", "₹9,000 Cr.");
    expect((await send(tampered)).status).toBe(403);
    expect((await send(await signed(payload({ sequence: 41 }), "other"))).status).toBe(403);
    const r400 = await send(good.slice(0, -1) + ',"x":1}');
    expect(r400.status).toBe(400); expect(r400.body.code).toBe("invalid_structure");
    const stale = await send(await signed(payload({ sequence: 42, signed_at: E.istStamp(Date.now() - 73 * 3600000) })));
    expect(stale.status).toBe(422); expect(stale.body.problems[0]).toMatch(/72 hours/);
    const old = await send(await signed(payload({ sequence: 43, edition_date: day(30) })));
    expect(old.status).toBe(422);
    expect(await ledgerRows("log")).toBe(0);
    expect(await readFeed()).toBeNull();
  });

  it("size, length, type, encoding, method and path limits", async () => {
    const text = await signed(payload({ sequence: 50 }));
    const noLen = await SELF.fetch(new Request("https://submit.example/v1/editions", { method: "POST", body: new ReadableStream({ start(c) { c.enqueue(E.utf8(text)); c.close(); } }), headers: { "content-type": "application/json" }, duplex: "half" }));
    expect([411, 413]).toContain(noLen.status);
    expect((await send(text, { "content-length": String(64 * 1024 + 1) })).status).toBe(413);              // refused before reading
    const big = "x".repeat(70000);
    expect((await SELF.fetch(post(big, { "content-length": "100" }))).status).toBe(413);                      // lies about its length: capped read
    expect((await send(text, { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    const bad = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    expect((await SELF.fetch(new Request("https://submit.example/v1/editions", { method: "POST", body: bad, headers: { "content-type": "application/json", "content-length": "4" } }))).status).toBe(400);
    expect((await SELF.fetch("https://submit.example/v1/editions")).status).toBe(405);
    expect((await SELF.fetch("https://submit.example/v1/feed.json")).status).toBe(404);
    expect((await SELF.fetch("https://submit.example/")).status).toBe(404);
    const pre = await SELF.fetch("https://submit.example/v1/editions", { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toBe("POST");
    expect(await ledgerRows("log")).toBe(0);
  });

  it("dry run verifies without touching the ledger", async () => {
    const r = await send(await signed(payload({ sequence: 60 })), { "x-stocklens-dry-run": "1" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "verified", dry_run: true, edition: { sequence: 60, items: ITEMS.length } });
    expect(await ledgerRows("log")).toBe(0);
    expect(await readFeed()).toBeNull();
  });

  it("publishing switched off, or no trusted key: verify-only / refuse, never publish", async () => {
    const text = await signed(payload({ sequence: 70 }));
    const off = await worker.fetch(post(text), Object.assign({}, env, { PUBLISHING_ENABLED: "false" }));
    expect(off.status).toBe(503);
    expect(await off.json()).toMatchObject({ code: "publishing_disabled", verified: true });
    const none = await worker.fetch(post(text), Object.assign({}, env, { TRUSTED_KEYS: "[]" }));
    expect(none.status).toBe(503);
    expect((await none.json()).code).toBe("not_configured");
    const broken = await worker.fetch(post(text), Object.assign({}, env, { TRUSTED_KEYS: "{not json" }));
    expect(broken.status).toBe(503);
    expect(await readFeed()).toBeNull();
  });

  it("per-IP rate limit (Workers rate-limiting binding)", async () => {
    const text = await signed(payload({ sequence: 80 }));
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await SELF.fetch(post(text, { "cf-connecting-ip": "203.0.113.9" }))).status);
    expect(codes).toContain(429);
    expect(codes.slice(0, 5).every((c) => c !== 429)).toBe(true);
  });
});

describe("failures keep the previous feed", () => {
  it("R2 write failure: accepted but pending, previous feed untouched, alarm publishes later", async () => {
    expect((await send(await signed(payload({ sequence: 90, edition_date: day(1) })))).status).toBe(202);
    const before = await readFeed();
    const text = await signed(payload({ sequence: 91 }));
    const real = env.FEED;
    const res = await runInDurableObject(ledgerStub(env), async (inst) => {
      inst.env = Object.assign({}, inst.env, { FEED: { put: async () => { throw new Error("R2 unavailable"); }, get: (k) => real.get(k), head: (k) => real.head(k) } });
      try { return await inst.submit(text); } finally { inst.env = Object.assign({}, inst.env, { FEED: real }); }
    });
    expect(res.code).toBe(202);
    expect(res.body).toMatchObject({ status: "accepted", published: false, pending: true });
    expect((await readFeed()).etag).toBe(before.etag);                                           // previous valid feed still live
    const st = await ledgerStub(env).status();
    expect(st.pending).toBe(true); expect(st.last_error).toMatch(/R2 unavailable/);
    expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
    const after = await ledgerStub(env).status();
    expect(after.pending).toBe(false); expect(after.last_error).toBeNull();
    expect((await feedEditions()).map((e) => e.payload.sequence)).toEqual([91, 90]);
    // and a resend of the same file while pending would have been acknowledged, not duplicated
    expect((await send(text)).body.status).toBe("already_accepted");
  });

  it("feed object changed outside the ledger: the ledger's state wins and a warning is recorded", async () => {
    await send(await signed(payload({ sequence: 95, edition_date: day(1) })));
    await env.FEED.put("v1/feed.json", '{"format":"something-else"}');
    expect((await send(await signed(payload({ sequence: 96 })))).body.published).toBe(true);
    expect((await feedEditions()).map((e) => e.payload.sequence)).toEqual([96, 95]);
    expect((await ledgerStub(env).status()).warning).toMatch(/changed outside the ledger/);
  });
});

describe("30-day window", () => {
  it("the daily alarm drops editions that leave the window, without any submission", async () => {
    await send(await signed(payload({ sequence: 110, edition_date: day(29) })));
    await send(await signed(payload({ sequence: 111 })));
    expect((await feedEditions())).toHaveLength(2);
    const v1 = JSON.parse((await readFeed()).text).feed_version;
    await runInDurableObject(ledgerStub(env), (inst) => { const t = Date.now() + 86400000 + 3600000; inst.clock = () => t; });
    expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
    const f = JSON.parse((await readFeed()).text);
    expect(f.editions.map((e) => e.payload.sequence)).toEqual([111]);
    expect(f.feed_version).toBe(v1 + 1);
    // nothing changed on the next daily run: no rewrite
    const etag = (await readFeed()).etag;
    await runInDurableObject(ledgerStub(env), (inst) => { const t = Date.now() + 2 * 86400000; inst.clock = () => t; });
    await runDurableObjectAlarm(ledgerStub(env));
    expect((await readFeed()).etag).toBe(etag);
  });
});

describe("recovery", () => {
  it("an empty ledger rebuilds itself from the signed live feed, so old editions stay refused", async () => {
    await send(await signed(payload({ sequence: 120, edition_date: day(1) })));
    const keep = await signed(payload({ sequence: 121 }));
    await send(keep);
    await runInDurableObject(ledgerStub(env), async (inst) => { inst.sql.exec("DELETE FROM meta"); inst.sql.exec("DELETE FROM editions"); inst.sql.exec("DELETE FROM log"); });
    const replay = await send(await signed(payload({ sequence: 119, edition_date: day(2) })));
    expect(replay.status).toBe(409); expect(replay.body.code).toBe("replay");
    expect((await send(keep)).body.status).toBe("already_accepted");
    const st = await ledgerStub(env).status();
    expect(st).toMatchObject({ recovered_from_feed: true, last_sequence: 121, active_editions: 2 });
  });

  it("an empty ledger with a feed that does not verify refuses everything and persists nothing", async () => {
    await send(await signed(payload({ sequence: 130 })));
    const f = JSON.parse((await readFeed()).text);
    f.editions[0].payload.items[0].text = "Forged text";
    await env.FEED.put("v1/feed.json", E.canonical(f));
    await runInDurableObject(ledgerStub(env), async (inst) => { inst.sql.exec("DELETE FROM meta"); inst.sql.exec("DELETE FROM editions"); inst.sql.exec("DELETE FROM log"); });
    const r = await send(await signed(payload({ sequence: 131, edition_date: day(1) })));
    expect(r.status).toBe(503); expect(r.body.code).toBe("ledger_unavailable");
    expect(await runInDurableObject(ledgerStub(env), (inst) => inst.meta("state", ""))).not.toBe("ready");
    expect(await ledgerRows("editions")).toBe(0);
    expect((await ledgerStub(env).status()).state).toBe("unavailable");
  });

  it("recovery of a larger feed proceeds in small steps, and nothing is active until every edition has verified", async () => {
    for (let i = 0; i < 9; i++) expect((await send(await signed(payload({ sequence: 150 + i, edition_date: day(i), document_sha256: String(i).repeat(64) })))).status).toBe(202);
    await runInDurableObject(ledgerStub(env), async (inst) => { for (const t of ["meta", "editions", "log"]) inst.sql.exec(`DELETE FROM ${t}`); });
    const first = await send(await signed(payload({ sequence: 170, edition_date: day(10) })));
    expect(first.status).toBe(503); expect(first.body.message).toMatch(/being rebuilt from the live feed \(2 of 9/);
    expect(await runInDurableObject(ledgerStub(env), (inst) => inst.meta("state", ""))).toBe("recovering");
    expect(await ledgerRows("editions")).toBe(0);
    for (const done of [4, 6, 8]) {                                     // any call, including status, also makes progress
      expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
      expect(await ledgerRows("editions")).toBe(0);
      expect(await runInDurableObject(ledgerStub(env), (inst) => inst.num("recovery_next"))).toBe(done);
    }
    expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);   // the 9th, then everything becomes active at once
    const st = await ledgerStub(env).status();
    expect(st).toMatchObject({ state: "ready", last_sequence: 158, active_editions: 9, recovered_from_feed: true });
    expect((await send(await signed(payload({ sequence: 149, edition_date: day(11) })))).body.code).toBe("replay");
  });

  it("MIN_SEQUENCE floor refuses editions below it", async () => {
    const text = await signed(payload({ sequence: 140 }));
    const res = await runInDurableObject(ledgerStub(env), async (inst) => {
      const saved = inst.env; inst.env = Object.assign({}, saved, { MIN_SEQUENCE: "1000" });
      try { return await inst.submit(text); } finally { inst.env = saved; }
    });
    expect(res.code).toBe(409); expect(res.body.message).toMatch(/minimum sequence/);
  });
});

describe("quotas and cooling down", () => {
  it("at most 10 accepted per hour", async () => {
    const stub = ledgerStub(env), codes = [];
    for (let i = 0; i < 11; i++) codes.push((await stub.submit(await signed(payload({ sequence: 200 + i, edition_date: day(i), document_sha256: (i + 10).toString(16).repeat(64).slice(0, 64) })))).code);
    expect(codes.slice(0, 10).every((c) => c === 202)).toBe(true);
    expect(codes[10]).toBe(429);
  });
  it("after 20 refused signed editions in an hour, the ledger cools down", async () => {
    const stub = ledgerStub(env);
    await stub.submit(await signed(payload({ sequence: 300 })));
    const old = await signed(payload({ sequence: 299, edition_date: day(1) }));
    const codes = [];
    for (let i = 0; i < 22; i++) codes.push((await stub.submit(old)).body.code);
    expect(codes.slice(0, 20).every((c) => c === "replay")).toBe(true);
    expect(codes.slice(20)).toEqual(["cooling_down", "cooling_down"]);
    expect((await stub.submit(await signed(payload({ sequence: 301, edition_date: day(2) })))).body.code).toBe("cooling_down");
  });
});
