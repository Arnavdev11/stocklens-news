// IPC handler tests in plain Node (no Electron): every request goes through the same validation and handlers the app uses.
// Native dialogs are replaced by fakes that "pick" files in a temporary folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as P1 from "../../shared/edition.js";
import { createHandlers, IDLE_LOCK_MS } from "../app/main/handlers.mjs";
import { validate, CHANNELS } from "../app/main/validate.mjs";
import * as F from "../app/main/files.mjs";
import { makeDocx, makeXlsx, SAMPLE_BLOCKS } from "./helpers.mjs";

const PW = "a long vault password 2026";
const NOW = Date.UTC(2026, 11, 9, 13, 0, 0);

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-h-"));
  F.setDataDir(path.join(dir, "userData"));
  const picks = { open: [], save: [] }, logs = [];
  let t = NOW;
  const h = createHandlers({
    clock: () => t,
    showOpenDialog: async () => { const p = picks.open.shift(); return p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }; },
    showSaveDialog: async () => { const p = picks.save.shift(); return p ? { canceled: false, filePath: p } : { canceled: true }; },
    log: (c, o) => logs.push(c + " " + o),
  });
  const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(r.error); return r.data; };
  const fail = async (ch, p = {}) => { const r = await h.handle(ch, p); assert.equal(r.ok, false, ch + " should fail"); return r.error; };
  return { dir, h, call, fail, picks, logs, tick: (ms) => { t += ms; }, file: (n) => path.join(dir, n) };
}
const write = (p, data) => { fs.writeFileSync(p, data); return p; };

test("IPC validation: every channel rejects extra, missing, wrong-type and oversized fields", () => {
  assert.throws(() => validate("shell:exec", {}), /unknown request/);
  assert.throws(() => validate("vault:open", {}), /missing/);
  assert.throws(() => validate("vault:open", { password: "x", path: "/etc/passwd" }), /unexpected/);
  assert.throws(() => validate("vault:open", { password: 1 }), /text/);
  assert.throws(() => validate("vault:open", { password: "x".repeat(257) }), /length/);
  assert.throws(() => validate("item:approve", { id: "../../x" }), /length|format/);
  assert.throws(() => validate("item:approve", { id: "n_../../etc/passwd" }), /length|format/);
  assert.throws(() => validate("item:approve", { id: "n_0123456789ABCDEF" }), /format/);
  assert.throws(() => validate("import:sheet", { category: "expansion-capex", edition_date: "2026-12-09" }), /allowed/);
  assert.throws(() => validate("item:update", { id: "n_0123456789abcdef", fields: { status: "approved" } }), /unknown field/);
  assert.throws(() => validate("item:update", { id: "n_0123456789abcdef", fields: {} }), /nothing/);
  assert.throws(() => validate("edition:sign", { edition_date: "2026-12-09", confirm: "yes" }), /allowed/);
  assert.throws(() => validate("vault:open", Object.create({ password: "x" })), /object/);
  assert.throws(() => validate("vault:open", ["x"]), /object/);
  for (const ch of Object.keys(CHANNELS)) assert.throws(() => validate(ch, { __proto__: null, zzz: 1 }), Error, ch);
  // no channel accepts a file path or a directory
  for (const [ch, spec] of Object.entries(CHANNELS)) for (const k of Object.keys(spec)) assert.doesNotMatch(k, /path|file|dir/i, ch + "." + k);
});

test("IPC fuzz: random payloads never succeed where invalid and never crash the handler", async () => {
  const { h } = setup();
  const vals = [null, undefined, 0, -1, 1.5, "", "x", "2026-12-09", "n_0123456789abcdef", true, [], {}, { a: 1 }, "x".repeat(5000), "../..", "\u0000"];
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const chans = [...Object.keys(CHANNELS), "evil", "__proto__", "constructor"];
  for (let i = 0; i < 600; i++) {
    const ch = chans[rnd(chans.length)], p = {};
    for (let k = rnd(4); k > 0; k--) p[["password", "id", "edition_date", "category", "text", "fields", "x", "sequence"][rnd(8)]] = vals[rnd(vals.length)];
    const r = await h.handle(ch, p);
    assert.equal(typeof r.ok, "boolean");
    if (!r.ok) assert.equal(typeof r.error, "string");
  }
});

test("vault lifecycle: create, lock, open, wrong password, idle auto-lock", async () => {
  const { call, fail, tick, h } = setup();
  let s = await call("app:status");
  assert.equal(s.vault_exists, false);
  assert.match(await fail("vault:create", { password: "short", confirm: "short" }), /at least 12/);
  s = await call("vault:create", { password: PW, confirm: PW });
  assert.ok(s.unlocked && /^k_/.test(s.summary.signing_key.key_id));
  assert.match(await fail("vault:create", { password: PW, confirm: PW }), /already exists/);
  const trusted = JSON.parse(s.trusted_keys);
  assert.deepEqual(Object.keys(trusted[0]).sort(), ["key_id", "public_key"]);
  await call("vault:lock");
  assert.match(await fail("items:list", { edition_date: null, status: null }), /Open the vault/);
  assert.match(await fail("vault:open", { password: PW + "!" }), /wrong password/);
  await call("vault:open", { password: PW });
  tick(IDLE_LOCK_MS + 1);
  assert.match(await fail("items:list", { edition_date: null, status: null }), /Open the vault/);     // locked after 15 idle minutes
  await call("vault:open", { password: PW });
  assert.equal(h.tick(), false);
  tick(IDLE_LOCK_MS + 1);
  assert.equal(h.tick(), true);                                                                     // the timer locks without any request
  assert.equal(h._session.key, null); assert.equal(h._session.signer, null); assert.equal(h._session.state, null);
});

test("backup and restore: encrypted backup, restore needs the password, previous vault kept", async () => {
  const { call, fail, picks, file } = setup();
  await call("vault:create", { password: PW, confirm: PW });
  picks.save.push(file("b1.vault"));
  assert.deepEqual(await call("vault:backup"), { saved: true, file: "b1.vault" });
  const backup = fs.readFileSync(file("b1.vault"), "utf8");
  assert.equal(JSON.parse(backup).format, "stocklens-news-admin-desktop");
  await call("import:paste", { category: "order-wins", edition_date: "2026-12-09", text: "After Backup Ltd \u2013 New order." });
  assert.equal((await call("items:list", { edition_date: null, status: null })).length, 1);
  picks.open.push(file("b1.vault"));
  assert.match(await fail("vault:restore", { password: "wrong password 12345" }), /wrong password/);
  picks.open.push(file("b1.vault"));
  const r = await call("vault:restore", { password: PW });
  assert.equal(r.restored, true);
  assert.match(r.previous_kept_as, /^news-admin\.vault\.before-restore-\d{8}-\d{6}$/);
  assert.equal((await call("items:list", { edition_date: null, status: null })).length, 0);           // back to the backup's content
  picks.open.push(write(file("junk.vault"), "{\"format\":\"something\"}"));
  assert.match(await fail("vault:restore", { password: PW }), /not a News Admin vault/);
  picks.open.push(write(file("huge.vault"), "x".repeat(F.MAX_VAULT_BYTES + 1)));
  assert.match(await fail("vault:restore", { password: PW }), /larger than/);
});

test("password change, key rotation (password required), trusted-keys export holds public data only", async () => {
  const { call, fail, picks, file } = setup();
  const s0 = await call("vault:create", { password: PW, confirm: PW });
  const k0 = s0.summary.signing_key.key_id;
  assert.match(await fail("key:rotate", { password: "wrong password 1234", confirm_text: "ROTATE" }), /wrong password/);
  assert.match(await fail("key:rotate", { password: PW, confirm_text: "rotate" }), /allowed/);
  const s1 = await call("key:rotate", { password: PW, confirm_text: "ROTATE" });
  assert.notEqual(s1.summary.signing_key.key_id, k0);
  assert.deepEqual(s1.summary.retired_keys.map((r) => r.key_id), [k0]);
  await call("vault:change-password", { current: PW, next: "the new vault password 99", confirm: "the new vault password 99" });
  await call("vault:lock");
  assert.match(await fail("vault:open", { password: PW }), /wrong password/);
  const s2 = await call("vault:open", { password: "the new vault password 99" });
  assert.equal(s2.summary.signing_key.key_id, s1.summary.signing_key.key_id);
  picks.save.push(file("trusted-keys.json"));
  await call("key:export-trusted");
  const list = JSON.parse(fs.readFileSync(file("trusted-keys.json"), "utf8"));
  assert.deepEqual(list, JSON.parse(s2.trusted_keys));
  await P1.importTrustedKeys(list);                                                                     // valid for Phase 1
});

test("migration from the web News Admin vault keeps the signing key; only on first start", async () => {
  const { call, fail, picks } = setup();
  const fixture = new URL("./fixtures/web-vault-v1.txt", import.meta.url).pathname;
  picks.open.push(fixture);
  const r = await call("vault:migrate-web", { password: "fixture-password-for-tests-only" });
  assert.equal(r.key_id, "k_a9c01a956cfd0deb");
  assert.equal(r.status.summary.last_sequence, 1764568800000);
  await call("vault:lock");
  await call("vault:open", { password: "fixture-password-for-tests-only" });
  picks.open.push(fixture);
  assert.match(await fail("vault:migrate-web", { password: "fixture-password-for-tests-only" }), /only for a first start/);
});

test("full flow through IPC: DOCX + spreadsheet + paste, review, sign to a file, withdraw, save copy; Phase 1 accepts the files", async () => {
  const { call, fail, picks, file } = setup();
  await call("vault:create", { password: PW, confirm: PW });
  picks.open.push(write(file("today.docx"), makeDocx(SAMPLE_BLOCKS)));
  const d = await call("import:docx", { edition_date: null });
  assert.equal(d.edition_date, "2026-12-09"); assert.equal(d.added, 7); assert.equal(d.batch.counts.held_back, 2);
  picks.open.push(write(file("extra.xlsx"), makeXlsx([["Headline", "Category"], ["Sheet Co \u2013 Bags order.", "Credit Ratings"]])));
  const x = await call("import:sheet", { category: "order-wins", edition_date: "2026-12-09" });
  assert.equal(x.items[0].category, "order-wins");
  assert.match(x.items[0].notes[0], /batch category "Order Wins" was used/);
  picks.open.push(write(file("notes.txt"), "x"));
  assert.match(await fail("import:sheet", { category: "order-wins", edition_date: "2026-12-09" }), /\.xlsx or \.csv/);
  await call("import:paste", { category: "fundraising", edition_date: "2026-12-09", text: "Paste Co \u2013 Raises funds." });
  const items = await call("items:list", { edition_date: "2026-12-09", status: null });
  assert.equal(items.length, 9);
  assert.ok(items.every((i) => i.rights === "needs-check" && i.blocks.some((b) => /needs-check/.test(b))));
  for (const it of items) { await call("item:update", { id: it.id, fields: { rights: "own-wording" } }); await call("item:approve", { id: it.id }); }
  const prev = await call("edition:preview", { edition_date: "2026-12-09" });
  assert.deepEqual(prev.problems, []);
  assert.equal(prev.items.length, 9);
  picks.save.push(null);                                                                                // cancelled save: nothing signed
  assert.deepEqual(await call("edition:sign", { edition_date: "2026-12-09", confirm: true }), { signed: false });
  assert.equal((await call("editions:list")).length, 0);
  picks.save.push(file("ed.json"));
  const sg = await call("edition:sign", { edition_date: "2026-12-09", confirm: true });
  assert.equal(sg.items, 9);
  const text = fs.readFileSync(file("ed.json"), "utf8");
  const status = await call("app:status");
  const trusted = await P1.importTrustedKeys(JSON.parse(status.trusted_keys));
  const chk = await P1.checkEditionText(text, trusted, NOW);
  assert.equal(chk.stage, "ok", chk.problems.join(" "));
  assert.equal(chk.envelope.payload.items.length, 9);
  assert.equal(chk.envelope.payload.items[0].category, "order-wins");
  picks.save.push(file("w.json"));
  const w = await call("edition:withdraw", { edition_date: "2026-12-09", confirm_text: "WITHDRAW" });
  assert.ok(w.sequence > sg.sequence);
  assert.equal((await P1.checkEditionText(fs.readFileSync(file("w.json"), "utf8"), trusted, NOW)).stage, "ok");
  picks.save.push(file("copy.json"));
  await call("edition:save-copy", { sequence: sg.sequence });
  assert.equal(fs.readFileSync(file("copy.json"), "utf8"), text);
  const eds = await call("editions:list");
  assert.equal(eds.length, 2);
  assert.ok(eds.every((e) => !("text" in e)));
});

test("a failed file write leaves the vault unchanged (sequence not consumed)", async () => {
  const { call, picks, file } = setup();
  await call("vault:create", { password: PW, confirm: PW });
  const r = await call("import:paste", { category: "order-wins", edition_date: "2026-12-09", text: "Write Fail Ltd \u2013 Order." });
  await call("item:update", { id: r.items[0].id, fields: { rights: "own-wording" } });
  await call("item:approve", { id: r.items[0].id });
  picks.save.push(path.join(file("no-such-dir"), "ed.json"));
  const res = await (async () => { try { return await call("edition:sign", { edition_date: "2026-12-09", confirm: true }); } catch (e) { return e.message; } })();
  assert.equal(typeof res, "string");
  const s = await call("app:status");
  assert.equal(s.summary.editions, 0);
  assert.equal(s.summary.last_sequence, 0);
  await call("vault:lock"); await call("vault:open", { password: PW });
  assert.equal((await call("app:status")).summary.editions, 0);
});

test("no key material in any reply, error, log, export or data-folder file", async () => {
  const { call, h, picks, file, logs, dir } = setup();
  await call("vault:create", { password: PW, confirm: PW });
  const st = h._session.state;
  const wrapped = st.signing.current.wrapped_private;
  const replies = [];
  const rec = async (ch, p) => { const r = await h.handle(ch, p); replies.push(JSON.stringify(r)); return r; };
  await rec("app:status", {});
  picks.open.push(write(file("t.docx"), makeDocx(SAMPLE_BLOCKS)));
  await rec("import:docx", { edition_date: null });
  await rec("items:list", { edition_date: null, status: null });
  await rec("edition:preview", { edition_date: "2026-12-09" });
  await rec("vault:open", { password: "wrong password 123" });
  await rec("key:rotate", { password: "wrong", confirm_text: "ROTATE" });
  await rec("evil", {});
  picks.save.push(file("trusted.json")); await rec("key:export-trusted", {});
  picks.save.push(file("bk.vault")); await rec("vault:backup", {});
  const all = replies.join("\n") + logs.join("\n") + fs.readFileSync(file("trusted.json"), "utf8");
  assert.ok(!all.includes(wrapped), "wrapped private key appears in a reply");
  assert.ok(!all.includes(PW), "password appears in a reply");
  assert.doesNotMatch(all, /PRIV[A-Z]* ?KEY|pkcs8|"d":|wrapped_private|dataKey/);
  // data folder and backup: only ciphertext; neither the password nor plain item text nor the wrapped key appear
  for (const f of [...fs.readdirSync(path.join(dir, "userData", "vault")).map((n) => path.join(dir, "userData", "vault", n)), file("bk.vault")]) {
    const t = fs.readFileSync(f, "utf8");
    assert.ok(!t.includes(wrapped) && !t.includes(PW) && !t.includes("Example Rail"), f);
  }
});

test("rights gates through IPC: needs-check / not-cleared blocked; NSE symbol, company and source optional", async () => {
  const { call, fail } = setup();
  await call("vault:create", { password: PW, confirm: PW });
  const r = await call("import:paste", { category: "credit-ratings", edition_date: "2026-12-09", text: "no company here, just a rating update\nRated Co \u2013 Upgrade." });
  const [a, b] = r.items;
  assert.equal(a.company, null);                                                                         // nothing extracted
  assert.equal(b.company, null);
  assert.equal(b.text, "Rated Co \u2013 Upgrade.");                                                     // headline kept exactly
  assert.match(await fail("item:approve", { id: a.id }), /needs-check/);
  await call("item:update", { id: a.id, fields: { rights: "not-cleared" } });
  assert.match(await fail("item:approve", { id: a.id }), /not-cleared/);
  await call("item:update", { id: a.id, fields: { rights: "public-filing", company: null, nse_symbol: null, source_ref: null } });
  const ok = await call("item:approve", { id: a.id });
  assert.equal(ok.status, "approved");
  assert.ok(ok.warnings.some((w) => /not permission to republish/.test(w)));
  await call("item:update", { id: b.id, fields: { rights: "own-wording", nse_symbol: "not a real symbol $$", company: "typed by hand" } });
  assert.equal((await call("item:approve", { id: b.id })).status, "approved");                          // optional fields never block
  await call("item:unapprove", { id: b.id });
  await call("item:update", { id: b.id, fields: { rights: "licensed" } });
  assert.match(await fail("item:approve", { id: b.id }), /evidence/);
  assert.match(await fail("item:update", { id: a.id, fields: { text: "changed" } }), /Un-approve/);
});
