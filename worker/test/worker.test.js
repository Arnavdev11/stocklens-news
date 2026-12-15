// Worker + Durable Object ledger tests, inside workerd (Miniflare), fully offline. Cloudflare Pages is the in-memory fake.
import { env, SELF, runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import * as E from "../../shared/edition.js";
import worker, { ledgerStub } from "../src/index.js";
import { payload, withdrawal, signed, post, readFeed, day, ITEMS, resetAll, fake } from "./util.js";

beforeEach(resetAll);

const send = async (text, headers) => { const r = await SELF.fetch(post(text, headers)); return { status: r.status, body: await r.json(), headers: r.headers }; };
const ledgerRows = (table) => runInDurableObject(ledgerStub(env), (inst) => inst.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
const liveSeqs = async () => { const f = await readFeed(); return f ? f.editions.map((e) => e.payload.sequence) : null; };
const withEnv = (over) => Object.assign({}, env, over);
const deployCalls = () => fake.state.calls.filter((c) => c.startsWith("POST") && c.endsWith("/deployments")).length;

describe("publishing to Pages", () => {
  it("accepts a signed edition and deploys it as static files, wording unchanged, readable only as signed data", async () => {
    const r = await send(await signed(payload({ sequence: 101 })));
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: "accepted", action: "publish", sequence: 101, published: true, replaced: false });
    const f = await readFeed();
    expect(f.problems).toEqual([]);
    expect(f.index.last_sequence).toBe(101);
    expect(f.editions[0].payload.items.map((i) => i.text)).toEqual(ITEMS.map((x) => x[1]));
    expect(fake.deployments.size).toBe(1);
    const files = Object.keys([...fake.deployments.values()][0].manifest).sort();
    expect(files).toEqual(["/404.html", "/" + E.FEED_PATH, "/" + f.index.editions[0].path].sort());
    // served with CORS for GetStockLens only; unknown paths are real 404s (not the single-page fallback)
    const site = await fake.handleSite(new Request("https://x.invalid/" + E.FEED_PATH));
    expect(site.headers.get("access-control-allow-origin")).toBe("https://getstocklens.in");
    expect(site.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fake.handleSite(new Request("https://x.invalid/v1/nothing.json"))).status).toBe(404);
    const st = await (await SELF.fetch("https://submit.example/v1/status")).json();
    expect(st).toMatchObject({ state: "ready", last_sequence: 101, pending: false, active_editions: 1, publishing_enabled: true, deployments_this_month: 1, feed_url: env.FEED_URL + "/v1/feed.json" });
    for (const [, text] of ITEMS) expect(JSON.stringify(st)).not.toContain(text);      // status never carries news text
    expect(fake.state.calls.filter((c) => c === "POST /pages/assets/upload").length).toBe(1);
  });

  it("a resend of the same file is safe: acknowledged, no new deployment", async () => {
    const text = await signed(payload({ sequence: 5 }));
    expect((await send(text)).status).toBe(202);
    const prod = fake.state.production;
    const again = await send(text);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("already_accepted");
    expect(fake.state.production).toBe(prod);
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
    expect(await liveSeqs()).toEqual([10]);
  });

  it("a correction replaces that date's items; the superseded deployment is deleted so the old text is unreachable", async () => {
    await send(await signed(payload({ sequence: 20, edition_date: day(1) })));
    await send(await signed(payload({ sequence: 21 })));
    const oldPath = (await readFeed()).index.editions[0].path;
    const fixed = payload({ sequence: 22, document_sha256: "b".repeat(64) });
    fixed.items = [{ category: "order-wins", position: 1, text: "Coal India – Wins 975 MW solar project worth ₹8,000 Cr (corrected)." }];
    const r = await send(await signed(fixed));
    expect(r.status).toBe(202); expect(r.body.replaced).toBe(true);
    const f = await readFeed();
    expect(f.index.editions.map((e) => e.edition_date)).toEqual([day(0), day(1)]);       // newest first
    expect(f.editions[0].payload.items.map((i) => i.text)).toEqual(["Coal India – Wins 975 MW solar project worth ₹8,000 Cr (corrected)."]);
    expect(f.editions[1].payload.items).toHaveLength(ITEMS.length);
    expect(fake.deployments.size).toBe(1);                                                // older deployments deleted
    for (const d of fake.deployments.values()) expect(d.manifest["/" + oldPath]).toBeUndefined();
    expect((await ledgerStub(env).status()).superseded_deployments_pending_deletion).toBe(0);
  });

  it("a withdrawal removes the date; resending the withdrawn edition does not restore it; withdrawing nothing is refused", async () => {
    await send(await signed(payload({ sequence: 30, edition_date: day(1) })));
    await send(await signed(payload({ sequence: 31 })));
    const w = await send(await signed(withdrawal({ sequence: 32, edition_date: day(1) })));
    expect(w.status).toBe(202); expect(w.body.action).toBe("withdraw");
    expect((await readFeed()).index.editions.map((e) => e.edition_date)).toEqual([day(0)]);
    const back = await send(await signed(payload({ sequence: 30, edition_date: day(1) })));
    expect(back.body).toMatchObject({ status: "already_accepted", superseded: true });
    expect((await readFeed()).index.editions.map((e) => e.edition_date)).toEqual([day(0)]);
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
    expect(results.every((r) => r.code === 202 || r.code === 409 || r.code === 429)).toBe(true);
    expect(await ledgerRows("log")).toBe(1);
  });

  it("50 concurrent copies of ONE edition: accepted once, the rest acknowledged, one deployment", async () => {
    const stub = ledgerStub(env), text = await signed(payload({ sequence: 600 }));
    const results = await Promise.all(Array.from({ length: 50 }, () => stub.submit(text)));
    expect(results.filter((r) => r.body.status === "accepted")).toHaveLength(1);
    expect(results.filter((r) => r.body.status === "already_accepted")).toHaveLength(49);
    expect(await liveSeqs()).toEqual([600]);
    expect(deployCalls()).toBe(1);
  });

  it("concurrent increasing sequences: deploys are serialised and the live feed ends at the highest", async () => {
    const stub = ledgerStub(env);
    const texts = await Promise.all([1, 2, 3, 4, 5].map((n) => signed(payload({ sequence: 700 + n, edition_date: day(n), document_sha256: String(n).repeat(64) }))));
    const results = await Promise.all(texts.map((t) => stub.submit(t)));
    const accepted = results.filter((r) => r.code === 202).map((r) => r.body.sequence);
    expect(accepted).toContain(705);
    const f = await readFeed();
    expect(f.index.last_sequence).toBe(705);
    expect(f.index.feed_version).toBe(accepted.length);
    expect(fake.deployments.size).toBe(1);
  });
});

describe("refused before the ledger", () => {
  it("bad signature, untrusted key, broken structure and stale signing are refused; nothing is deployed", async () => {
    const good = await signed(payload({ sequence: 40 }));
    expect((await send(good.replace("₹8,000 Cr.", "₹9,000 Cr."))).status).toBe(403);
    expect((await send(await signed(payload({ sequence: 41 }), "other"))).status).toBe(403);
    const r400 = await send(good.slice(0, -1) + ',"x":1}');
    expect(r400.status).toBe(400); expect(r400.body.code).toBe("invalid_structure");
    const stale = await send(await signed(payload({ sequence: 42, signed_at: E.istStamp(Date.now() - 73 * 3600000) })));
    expect(stale.status).toBe(422); expect(stale.body.problems[0]).toMatch(/72 hours/);
    expect((await send(await signed(payload({ sequence: 43, edition_date: day(30) })))).status).toBe(422);
    expect(await ledgerRows("log")).toBe(0);
    expect(fake.state.calls).toEqual([]);
  });

  it("size, length, type, encoding, method and path limits", async () => {
    const text = await signed(payload({ sequence: 50 }));
    const noLen = await SELF.fetch(new Request("https://submit.example/v1/editions", { method: "POST", body: new ReadableStream({ start(c) { c.enqueue(E.utf8(text)); c.close(); } }), headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.1" }, duplex: "half" }));
    expect([411, 413]).toContain(noLen.status);
    expect((await send(text, { "content-length": String(64 * 1024 + 1) })).status).toBe(413);
    expect((await SELF.fetch(post("x".repeat(70000), { "content-length": "100" }))).status).toBe(413);
    expect((await send(text, { "content-type": "application/x-www-form-urlencoded" })).status).toBe(415);
    const bad = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    expect((await SELF.fetch(new Request("https://submit.example/v1/editions", { method: "POST", body: bad, headers: { "content-type": "application/json", "content-length": "4", "cf-connecting-ip": "192.0.2.2" } }))).status).toBe(400);
    expect((await SELF.fetch("https://submit.example/v1/editions")).status).toBe(405);
    expect((await SELF.fetch("https://submit.example/v1/feed.json")).status).toBe(404);      // the Worker never serves the feed
    expect((await SELF.fetch("https://submit.example/")).status).toBe(404);
    const pre = await SELF.fetch("https://submit.example/v1/editions", { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toBe("POST");
    expect(await ledgerRows("log")).toBe(0);
  });

  it("dry run verifies without touching the ledger or Pages", async () => {
    const r = await send(await signed(payload({ sequence: 60 })), { "x-stocklens-dry-run": "1" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: "verified", dry_run: true, edition: { sequence: 60, items: ITEMS.length } });
    expect(await ledgerRows("log")).toBe(0);
    expect(fake.state.calls).toEqual([]);
  });

  it("publishing off, no trusted key, or incomplete Pages settings: verify-only / refuse, never publish", async () => {
    const text = await signed(payload({ sequence: 70 }));
    const off = await worker.fetch(post(text), withEnv({ PUBLISHING_ENABLED: "false", CF_PAGES_TOKEN: "" }));
    expect(off.status).toBe(503);
    expect(await off.json()).toMatchObject({ code: "publishing_disabled", verified: true });
    const none = await worker.fetch(post(text), withEnv({ TRUSTED_KEYS: "[]" }));
    expect(none.status).toBe(503); expect((await none.json()).code).toBe("not_configured");
    const broken = await worker.fetch(post(text), withEnv({ TRUSTED_KEYS: "{not json" }));
    expect(broken.status).toBe(503);
    for (const over of [{ CF_PAGES_TOKEN: "" }, { FEED_URL: "https://feed.example.com" }, { CF_API_BASE: "https://api.evil.example" }, { CF_ACCOUNT_ID: "x" },
      { ALLOWED_ORIGIN: "http://getstocklens.in" }, { CF_API_BASE: "" }]) {
      const r = await worker.fetch(post(text), withEnv(over));
      expect(r.status, JSON.stringify(over)).toBe(503);
      expect((await r.json()).message, JSON.stringify(over)).toMatch(/Pages settings are incomplete/);
    }
    expect(fake.state.calls).toEqual([]);
  });
});

describe("rate limiting fails closed", () => {
  it("per-IP limit (Workers rate-limiting binding)", async () => {
    const text = await signed(payload({ sequence: 80 }));
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await SELF.fetch(post(text, { "cf-connecting-ip": "203.0.113.9" }))).status);
    expect(codes).toContain(429);
    expect(codes.slice(0, 5).every((c) => c !== 429)).toBe(true);
  });
  it("a missing, failing or misbehaving limiter refuses the request", async () => {
    const text = await signed(payload({ sequence: 81 }));
    const cases = [
      ["missing", { SUBMIT_LIMITER: undefined }, 503],
      ["throws", { SUBMIT_LIMITER: { limit: async () => { throw new Error("binding failure"); } } }, 503],
      ["not a function", { SUBMIT_LIMITER: { limit: 1 } }, 503],
      ["odd answer", { SUBMIT_LIMITER: { limit: async () => ({}) } }, 429],
    ];
    for (const [what, over, code] of cases) {
      const r = await worker.fetch(post(text), withEnv(over));
      expect(r.status, what).toBe(code);
      expect((await r.json()).code, what).toBe(code === 503 ? "rate_limiter_unavailable" : "rate_limited");
    }
    const s = await worker.fetch(new Request("https://submit.example/v1/status"), withEnv({ STATUS_LIMITER: undefined }));
    expect(s.status).toBe(503);
    expect(await ledgerRows("log")).toBe(0);
  });
});

describe("failures keep the previous feed live", () => {
  it("deployment failure: accepted but pending, previous deployment untouched, alarm publishes later", async () => {
    expect((await send(await signed(payload({ sequence: 90, edition_date: day(1) })))).status).toBe(202);
    const prod = fake.state.production;
    fake.fail("deploy");
    const text = await signed(payload({ sequence: 91 }));
    const res = await send(text);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "accepted", published: false, pending: true });
    expect(fake.state.production).toBe(prod);
    expect(await liveSeqs()).toEqual([90]);
    const st = await ledgerStub(env).status();
    expect(st.pending).toBe(true); expect(st.last_error).toMatch(/create deployment: HTTP 500/);
    expect((await send(text)).body).toMatchObject({ status: "already_accepted", pending: true });
    expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
    const after = await ledgerStub(env).status();
    expect(after.pending).toBe(false); expect(after.last_error).toBeNull();
    expect(await liveSeqs()).toEqual([91, 90]);
  });

  it("upload, token and project-read failures are handled the same way", async () => {
    for (const [i, op] of ["upload", "token", "project"].entries()) {
      fake.fail(op);
      const r = await send(await signed(payload({ sequence: 92 + i * 2, edition_date: day(i), document_sha256: String(i).repeat(64) })));
      expect(r.body.pending, op).toBe(true);
      await runDurableObjectAlarm(ledgerStub(env));
      expect((await ledgerStub(env).status()).pending, op).toBe(false);
    }
    expect(await liveSeqs()).toEqual([92, 94, 96]);
  });

  it("an old deployment that cannot be deleted is retried by the alarm", async () => {
    await send(await signed(payload({ sequence: 97, edition_date: day(1) })));
    fake.fail("delete");
    await send(await signed(payload({ sequence: 98 })));
    let st = await ledgerStub(env).status();
    expect(st.superseded_deployments_pending_deletion).toBe(1);
    expect(st.warning).toMatch(/could not be deleted/);
    expect(fake.deployments.size).toBe(2);
    await runDurableObjectAlarm(ledgerStub(env));
    st = await ledgerStub(env).status();
    expect(st.superseded_deployments_pending_deletion).toBe(0);
    expect(fake.deployments.size).toBe(1);
  });

  it("a deployment made outside the ledger is detected, replaced and deleted", async () => {
    await send(await signed(payload({ sequence: 99, edition_date: day(1) })));
    const outside = await fake.outsideDeploy([["v1/feed.json", '{"format":"something-else"}', "application/json"]]);
    expect((await send(await signed(payload({ sequence: 100 })))).body.published).toBe(true);
    expect(await liveSeqs()).toEqual([100, 99]);
    expect(fake.deployments.has(outside)).toBe(false);
    expect((await ledgerStub(env).status()).warning).toMatch(/changed outside the ledger/);
  });

  it("monthly deployment budget: when used up, new editions are refused instead of piling up", async () => {
    await runInDurableObject(ledgerStub(env), (inst) => { inst.sql.exec("INSERT INTO meta (k, v) VALUES ('state', 'ready')"); inst.sql.exec("INSERT INTO quota (bucket, n) VALUES (?, ?)", inst.deployBucket(Date.now()), 450); });
    const r = await send(await signed(payload({ sequence: 120 })));
    expect(r.status).toBe(429); expect(r.body.code).toBe("deploy_budget");
    expect((await ledgerStub(env).status()).deployment_budget_left).toBe(0);
    expect(deployCalls()).toBe(0);
  });
});

describe("30-day window", () => {
  it("the daily alarm drops editions that leave the window, without any submission", async () => {
    await send(await signed(payload({ sequence: 110, edition_date: day(29) })));
    await send(await signed(payload({ sequence: 111 })));
    expect(await liveSeqs()).toEqual([111, 110]);
    const v1 = (await readFeed()).index.feed_version;
    await runInDurableObject(ledgerStub(env), (inst) => { const t = Date.now() + 86400000 + 3600000; inst.clock = () => t; });
    expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
    const f = await readFeed();
    expect(f.editions.map((e) => e.payload.sequence)).toEqual([111]);
    expect(f.index.feed_version).toBe(v1 + 1);
    const prod = fake.state.production;           // nothing changed on the next daily run: no new deployment
    await runInDurableObject(ledgerStub(env), (inst) => { const t = Date.now() + 2 * 86400000; inst.clock = () => t; });
    await runDurableObjectAlarm(ledgerStub(env));
    expect(fake.state.production).toBe(prod);
  });
});

describe("recovery", () => {
  const wipe = () => runInDurableObject(ledgerStub(env), async (inst) => { for (const t of ["meta", "editions", "log"]) inst.sql.exec(`DELETE FROM ${t}`); });

  it("an empty ledger rebuilds itself from the signed live feed, so old editions stay refused", async () => {
    await send(await signed(payload({ sequence: 120, edition_date: day(1) })));
    const keep = await signed(payload({ sequence: 121 }));
    await send(keep);
    await wipe();
    const replay = await send(await signed(payload({ sequence: 119, edition_date: day(2) })));
    expect(replay.status).toBe(409); expect(replay.body.code).toBe("replay");
    expect((await send(keep)).body.status).toBe("already_accepted");
    expect(await ledgerStub(env).status()).toMatchObject({ recovered_from_feed: true, last_sequence: 121, active_editions: 2 });
    // it can publish again afterwards (the recovered asset hashes are right: the fake checks every upload's hash)
    expect((await send(await signed(payload({ sequence: 122, edition_date: day(3) })))).body.published).toBe(true);
    expect(await liveSeqs()).toEqual([121, 120, 122]);
    expect((await readFeed()).problems).toEqual([]);
  });

  it("a forged edition file in the live feed: everything refused, nothing persisted", async () => {
    await send(await signed(payload({ sequence: 130 })));
    const idx = await fake.read(E.FEED_PATH), entry = JSON.parse(idx).editions[0];
    const forged = (await fake.read(entry.path)).replace("Coal India", "Forged Ltd");
    await fake.outsideDeploy([[E.FEED_PATH, idx, "application/json"], [entry.path, forged, "application/json"]]);
    await wipe();
    const r = await send(await signed(payload({ sequence: 131, edition_date: day(1) })));
    expect(r.status).toBe(503); expect(r.body.code).toBe("ledger_unavailable");
    expect(await ledgerRows("editions")).toBe(0);
    expect((await ledgerStub(env).status()).state).toBe("unavailable");
  });

  it("a feed site that answers with a page instead of a 404 is never mistaken for 'no feed'", async () => {
    await send(await signed(payload({ sequence: 140 })));
    await wipe();
    await fake.outsideDeploy([["index.html", "<html>placeholder</html>", "text/html"]]);   // no 404.html: SPA fallback answers 200
    const r = await send(await signed(payload({ sequence: 141, edition_date: day(1) })));
    expect(r.status).toBe(503);
    expect(r.body.message).toMatch(/did not verify/);
    expect(await runInDurableObject(ledgerStub(env), (inst) => inst.meta("state", ""))).not.toBe("ready");
  });

  it("no feed deployed yet (real 404): a fresh start", async () => {
    await fake.outsideDeploy([["404.html", "<html>Not found</html>", "text/html"]]);
    const r = await send(await signed(payload({ sequence: 150 })));
    expect(r.status).toBe(202);
    expect(await ledgerStub(env).status()).toMatchObject({ recovered_from_feed: false, last_sequence: 150 });
  });

  it("recovery of a larger feed proceeds in small steps; nothing is active until every edition has verified", async () => {
    for (let i = 0; i < 9; i++) expect((await send(await signed(payload({ sequence: 150 + i, edition_date: day(i), document_sha256: String(i).repeat(64) })))).status).toBe(202);
    await wipe();
    const first = await send(await signed(payload({ sequence: 170, edition_date: day(10) })));
    expect(first.status).toBe(503); expect(first.body.message).toMatch(/being rebuilt from the live feed \(4 of 9/);
    expect(await ledgerRows("editions")).toBe(0);
    for (const done of [8]) {
      expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
      expect(await ledgerRows("editions")).toBe(0);
      expect(await runInDurableObject(ledgerStub(env), (inst) => inst.num("recovery_next"))).toBe(done);
    }
    expect(await runDurableObjectAlarm(ledgerStub(env))).toBe(true);
    expect(await ledgerStub(env).status()).toMatchObject({ state: "ready", last_sequence: 158, active_editions: 9, recovered_from_feed: true });
    expect((await send(await signed(payload({ sequence: 149, edition_date: day(11) })))).body.code).toBe("replay");
  });

  it("recovery of the largest editions verifies only one per step (CPU budget)", async () => {
    const big = (i) => { const p = payload({ sequence: 180 + i, edition_date: day(i), document_sha256: String(i).repeat(64) });
      p.items = Array.from({ length: 200 }, (_, j) => ({ category: "order-wins", position: j + 1, text: ("Large item " + j + " ").repeat(15).trim() })); return p; };
    for (let i = 0; i < 3; i++) expect((await send(await signed(big(i)))).status).toBe(202);
    await wipe();
    expect((await send(await signed(payload({ sequence: 190, edition_date: day(5) })))).body.message).toMatch(/\(1 of 3/);
    await runDurableObjectAlarm(ledgerStub(env));
    expect(await runInDurableObject(ledgerStub(env), (inst) => inst.num("recovery_next"))).toBe(2);
    await runDurableObjectAlarm(ledgerStub(env));
    expect(await ledgerStub(env).status()).toMatchObject({ state: "ready", active_editions: 3 });
  });

  it("MIN_SEQUENCE floor refuses editions below it", async () => {
    const text = await signed(payload({ sequence: 160 }));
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
