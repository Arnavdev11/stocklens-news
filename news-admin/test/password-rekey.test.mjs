// SECURITY REGRESSION (audit finding HIGH-1): a password change must RE-KEY the vault.
// Before the fix, a password change re-wrapped the SAME data key, so the old password + any older copy (backup, .prev,
// before-restore) recovered the data key and decrypted every vault file saved after the change - including the wrapped signing key.
//
// The "attacker" below is an INDEPENDENT implementation of the vault format (plain WebCrypto, no app code): given a vault file and
// its password it recovers the raw data key, then tries to decrypt other files and unwrap signing keys with it. A positive control
// proves the attacker works on the copies it is entitled to open; the assertions prove it fails on everything saved after the change.
// Fictional vaults and throwaway passwords only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import * as P1 from "../../shared/edition.js";
import * as V from "../app/core/vault.mjs";
import * as S from "../app/core/store.mjs";
import { createHandlers } from "../app/main/handlers.mjs";
import * as F from "../app/main/files.mjs";

const A = "old throwaway password A1", B = "new throwaway password B2", C = "third throwaway password C3";
const NOW = Date.UTC(2026, 11, 9, 13, 0, 0);                 // 18:30 IST, 9 December 2026
const DATE = "2026-12-09";
const subtle = globalThis.crypto.subtle;
const enc = (s) => new TextEncoder().encode(s);
const u8 = (s) => new Uint8Array(Buffer.from(s, "base64"));
const KEY_AAD = enc("stocklens-news-admin-web data key v1");
const EC = { name: "ECDSA", namedCurve: "P-256" };

// ------------------------------------------------------------------------------------------------ independent attacker / reader
/* vault text + password -> raw data key bytes (throws if the password does not open THIS file) */
async function rawDataKey(text, password) {
  const d = JSON.parse(text);
  const base = await subtle.importKey("raw", enc(password), "PBKDF2", false, ["deriveKey"]);
  const kek = await subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: u8(d.kdf.salt), iterations: d.kdf.iterations }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: u8(d.key.iv), additionalData: KEY_AAD }, kek, u8(d.key.wrapped)));
}
/* raw data key + ANY vault text -> its decrypted state (throws if the data key does not fit) */
async function decryptWith(raw, text) {
  const d = JSON.parse(text);
  const k = await subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const aad = enc(JSON.stringify({ created_at: d.created_at, format: d.format, kdf: { hash: d.kdf.hash, iterations: d.kdf.iterations, name: d.kdf.name, salt: d.kdf.salt }, key: { iv: d.key.iv, wrapped: d.key.wrapped }, version: d.version }));
  const pt = await subtle.decrypt({ name: "AES-GCM", iv: u8(d.data.iv), additionalData: aad }, k, u8(d.data.ciphertext));
  return JSON.parse(zlib.gunzipSync(Buffer.from(pt)).toString("utf8"));
}
/* raw data key + signing key record -> unwrapped private key (throws if the data key does not fit) */
async function unwrapWith(raw, rec) {
  const k = await subtle.importKey("raw", raw, "AES-GCM", false, ["unwrapKey"]);
  return subtle.unwrapKey("pkcs8", u8(rec.wrapped_private), k, { name: "AES-GCM", iv: u8(rec.iv), additionalData: enc("stocklens-news signing key v1|" + rec.key_id + "|" + rec.public_key) }, EC, true, ["sign"]);
}
/* everything an attacker holding (oldText, oldPassword) can try against a newer vault file */
async function attackFails(oldText, oldPassword, newText, newPassword, label) {
  const raw = await rawDataKey(oldText, oldPassword);                                 // positive control: the attacker's copy opens ...
  const own = await decryptWith(raw, oldText);
  assert.ok(own && own.app, label + ": positive control (attacker can read its own old copy)");
  if (own.signing && own.signing.current) await unwrapWith(raw, own.signing.current); // ... and its own wrapped signing key
  await assert.rejects(decryptWith(raw, newText), label + ": old data key decrypts the NEW file");          // ... but not the new file
  await assert.rejects(rawDataKey(newText, oldPassword), label + ": old password unwraps the NEW data key");
  await assert.rejects(V.openDoc(newText, oldPassword), /wrong password/, label + ": app opens the NEW file with the old password");
  const newRec = (await decryptWith(await rawDataKey(newText, newPassword), newText)).signing.current;
  if (newRec) await assert.rejects(unwrapWith(raw, newRec), label + ": old data key unwraps the NEW signing key");
}

async function vaultWithEdition(password) {
  const key = await V.createKey(password), st = S.emptyState(NOW);
  const made = await V.createSigningKey(key, NOW); S.setSigningKey(st, made.record);
  S.addManual(st, { editionDate: DATE, category: "order-wins", text: "TEST Rekey Fictional Ltd \u2013 Wins test order (fictional).", textSha: "a".repeat(64) });
  const it = st.items[0]; S.updateItem(st, it.id, { rights: "own-wording" }); S.approve(st, it.id);
  const prep = S.preparePublish(st, DATE, NOW);
  await S.signEdition(st, made.signer, prep.payload, prep.items, NOW);
  return { key, st, record: made.record, text: await V.seal(key, st, NOW) };
}

// ------------------------------------------------------------------------------------------------ core
test("HIGH-1 regression: old password + older copy cannot decrypt files saved after a password change (attacker model)", async () => {
  const v = await vaultWithEdition(A);
  const r = await V.changePassword(v.text, A, B, B, NOW + 1000);
  // a later ordinary save under the new key (e.g. after importing more items)
  S.addManual(r.state, { editionDate: DATE, category: "order-wins", text: "TEST Later Fictional Ltd \u2013 Bags test order (fictional).", textSha: "b".repeat(64) });
  const later = await V.seal(r.key, r.state, NOW + 2000);
  await attackFails(v.text, A, r.text, B, "change file");
  await attackFails(v.text, A, later, B, "later save");
  // the raw data keys differ (not just their wrapping)
  const oldRaw = await rawDataKey(v.text, A), newRaw = await rawDataKey(r.text, B);
  assert.notDeepEqual(Buffer.from(oldRaw), Buffer.from(newRaw));
  assert.deepEqual(Buffer.from(newRaw), Buffer.from(await rawDataKey(later, B)));        // ordinary saves keep the new key
  // the independent reader opens the new file with the new password (same format as before: older builds can read it)
  const st = await decryptWith(newRaw, later);
  assert.equal(st.signing.current.key_id, v.record.key_id);
  await unwrapWith(newRaw, st.signing.current);
  // the new password does not open the old copy (it was never re-written)
  await assert.rejects(V.openDoc(v.text, B), /wrong password/);
});

test("HIGH-1 regression: a chain of password changes - every older (password, copy) pair is locked out of newer files", async () => {
  const v = await vaultWithEdition(A);
  const r1 = await V.changePassword(v.text, A, B, B, NOW + 1000);
  const r2 = await V.changePassword(r1.text, B, C, C, NOW + 2000);
  await attackFails(v.text, A, r2.text, C, "A copy vs C file");
  await attackFails(r1.text, B, r2.text, C, "B copy vs C file");
  const raws = [await rawDataKey(v.text, A), await rawDataKey(r1.text, B), await rawDataKey(r2.text, C)].map((x) => Buffer.from(x).toString("hex"));
  assert.equal(new Set(raws).size, 3);
  const o = await V.openDoc(r2.text, C);
  assert.equal(o.state.signing.current.key_id, v.record.key_id);
  assert.equal(o.state.last_sequence, v.st.last_sequence);
});

test("password change keeps key id, public key, created_at, sequence, items and history; only wrapping changes", async () => {
  const v = await vaultWithEdition(A);
  const before = (await V.openDoc(v.text, A)).state;
  const r = await V.changePassword(v.text, A, B, B, NOW + 1000);
  const after = (await V.openDoc(r.text, B)).state;
  const strip = (s) => ({ ...s, signing: { ...s.signing, current: { ...s.signing.current, wrapped_private: null, iv: null } } });
  assert.deepEqual(strip(after), strip(before));                                          // everything else identical
  assert.notEqual(after.signing.current.wrapped_private, before.signing.current.wrapped_private);
  assert.notEqual(after.signing.current.iv, before.signing.current.iv);
  // the re-wrapped key is the same key: it signs, and Phase 1 verifies with the UNCHANGED public trusted key
  assert.equal(r.signer.privateKey.extractable, false);
  assert.deepEqual(r.signer.privateKey.usages, ["sign"]);
  await assert.rejects(subtle.exportKey("pkcs8", r.signer.privateKey));
  S.addManual(r.state, { editionDate: DATE, category: "credit-ratings", text: "TEST After Fictional Ltd \u2013 Rating reaffirmed (fictional).", textSha: "c".repeat(64) });
  const it = r.state.items.at(-1); S.updateItem(r.state, it.id, { rights: "own-wording" }); S.approve(r.state, it.id);
  const prep = S.preparePublish(r.state, DATE, NOW + 5000);
  assert.ok(prep.payload.sequence > before.last_sequence);
  const signed = await S.signEdition(r.state, r.signer, prep.payload, prep.items, NOW + 5000);
  assert.deepEqual(S.trustedKeys(r.state), S.trustedKeys(before));                        // trusted-keys.json unchanged
  const chk = await P1.checkEditionText(signed, await P1.importTrustedKeys(S.trustedKeys(before)), NOW + 5000);
  assert.equal(chk.stage, "ok", chk.problems.join(" "));
  assert.equal(r.state.editions.length, 2);
  // no key material in the result object apart from the vault text and non-extractable CryptoKeys
  assert.ok(!/PRIVATE|"d":/.test(JSON.stringify({ state: r.state.signing })));
});

test("password change refuses: wrong current password, weak or mismatched new password, damaged file - nothing returned", async () => {
  const v = await vaultWithEdition(A);
  await assert.rejects(V.changePassword(v.text, "not the password 123", B, B), /wrong password/);
  await assert.rejects(V.changePassword(v.text, A, "short", "short"), /at least 12/);
  await assert.rejects(V.changePassword(v.text, A, B, B + "x"), /do not match/);
  const d = JSON.parse(v.text); d.data.ciphertext = d.data.ciphertext.slice(0, -8) + "AAAAAAA=";
  await assert.rejects(V.changePassword(JSON.stringify(d), A, B, B), /wrong password or damaged|damaged/);
  // a vault without a signing key re-keys too
  const key = await V.createKey(A), text = await V.seal(key, S.emptyState(NOW), NOW);
  const r = await V.changePassword(text, A, B, B, NOW);
  assert.equal(r.signer, null);
  await attackFails(text, A, r.text, B, "no-key vault");
});

// ------------------------------------------------------------------------------------------------ through the app's IPC
function setup(initialVault) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-rekey-"));
  F.setDataDir(path.join(dir, "userData"));
  if (initialVault !== undefined) fs.writeFileSync(path.join(F.dataDir(), "news-admin.vault"), initialVault);
  const picks = { open: [], save: [] };
  let t = NOW;
  const h = createHandlers({
    clock: () => t,
    showOpenDialog: async () => { const p = picks.open.shift(); return p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }; },
    showSaveDialog: async () => { const p = picks.save.shift(); return p ? { canceled: false, filePath: p } : { canceled: true }; },
  });
  const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(r.error); return r.data; };
  const fail = async (ch, p = {}) => { const r = await h.handle(ch, p); assert.equal(r.ok, false, ch + " should fail"); return r.error; };
  const vf = (n = "news-admin.vault") => path.join(F.dataDir(), n);
  const read = (p) => fs.readFileSync(p, "utf8");
  return { dir, call, fail, picks, vf, read, file: (n) => path.join(dir, n), setTime: (ms) => { t = ms; } };
}
async function signToday(call, picks, file, date, text, name) {
  await call("item:add", { category: "order-wins", edition_date: date, text });
  for (const it of await call("items:list", { edition_date: date, status: "draft" })) { await call("item:update", { id: it.id, fields: { rights: "own-wording" } }); await call("item:approve", { id: it.id }); }
  picks.save.push(file(name));
  return call("edition:sign", { edition_date: date, confirm: true });
}

test("IPC: password change re-keys the vault file; backups untouched; old password + backup/.prev locked out; key and sequence continue", async () => {
  const { call, fail, picks, vf, read, file, setTime } = setup();
  await call("vault:create", { password: A, confirm: A });
  const s1 = await signToday(call, picks, file, DATE, "TEST One Fictional Ltd \u2013 Wins test order (fictional).", "ed1.json");
  picks.save.push(file("backup-before.vault"));
  await call("vault:backup");
  const backupBytes = read(file("backup-before.vault"));
  const status0 = await call("app:status");
  const vaultBefore = read(vf());
  // wrong current password / weak password: refused, vault file unchanged
  assert.match(await fail("vault:change-password", { current: "wrong password 12345", next: B, confirm: B }), /wrong password/);
  assert.match(await fail("vault:change-password", { current: A, next: "short", confirm: "short" }), /at least 12/);
  assert.equal(read(vf()), vaultBefore);
  // the change
  setTime(NOW + 60000);
  const st = await call("vault:change-password", { current: A, next: B, confirm: B });
  assert.equal(st.summary.signing_key.key_id, status0.summary.signing_key.key_id);
  assert.equal(st.summary.last_sequence, status0.summary.last_sequence);
  assert.equal(st.trusted_keys, status0.trusted_keys);
  const vaultAfter = read(vf());
  assert.equal(read(vf("news-admin.vault.prev")), vaultBefore);                         // .prev = the pre-change save (old key)
  assert.equal(read(file("backup-before.vault")), backupBytes);                          // backup never touched
  // a later ordinary save (new items) under the new key
  await call("item:add", { category: "fundraising", edition_date: DATE, text: "TEST Later Fictional Ltd \u2013 Raises test funds (fictional)." });
  const vaultLater = read(vf());
  await attackFails(backupBytes, A, vaultAfter, B, "backup vs change file");
  await attackFails(backupBytes, A, vaultLater, B, "backup vs later save");
  await attackFails(vaultBefore, A, vaultLater, B, ".prev vs later save");
  // lock / wrong password / reopen
  await call("vault:lock");
  assert.match(await fail("vault:open", { password: A }), /wrong password/);
  const re = await call("vault:open", { password: B });
  assert.equal(re.summary.signing_key.key_id, status0.summary.signing_key.key_id);
  // signing continues with the same key and a higher sequence; Phase 1 accepts with the unchanged trusted key
  setTime(NOW + 120000);
  const s2 = await signToday(call, picks, file, DATE, "TEST Two Fictional Ltd \u2013 Bags test order (fictional).", "ed2.json");
  assert.ok(s2.sequence > s1.sequence);
  const trusted = await P1.importTrustedKeys(JSON.parse(status0.trusted_keys));
  for (const n of ["ed1.json", "ed2.json"]) assert.equal((await P1.checkEditionText(read(file(n)), trusted, NOW + 120000)).stage, "ok", n);
  assert.deepEqual((await call("editions:list")).map((e) => e.sequence), [s2.sequence, s1.sequence]);   // history kept
  picks.save.push(file("backup-after.vault"));
  await call("vault:backup");
  // restore: the pre-change backup needs ITS password (A), not B; restoring keeps the current vault as before-restore
  picks.open.push(file("backup-before.vault"));
  assert.match(await fail("vault:restore", { password: B }), /wrong password/);
  const preRestore = read(vf());
  picks.open.push(file("backup-before.vault"));
  const rs = await call("vault:restore", { password: A });
  assert.equal(rs.restored, true);
  assert.equal(read(vf(rs.previous_kept_as)), preRestore);                                // nothing lost
  assert.equal(read(file("backup-before.vault")), backupBytes);                          // backup still untouched
  assert.equal(rs.status.summary.signing_key.key_id, status0.summary.signing_key.key_id);
  // ... and the backup made AFTER the change restores with B (not A), with both editions in its history
  picks.open.push(file("backup-after.vault"));
  assert.match(await fail("vault:restore", { password: A }), /wrong password/);
  picks.open.push(file("backup-after.vault"));
  const ra = await call("vault:restore", { password: B });
  assert.equal(ra.status.summary.editions, 2);
  assert.equal(ra.status.summary.last_sequence, s2.sequence);
});

test("IPC: a failed write during the password change leaves the vault and the open session unchanged", async () => {
  const { call, fail, vf, read } = setup();
  await call("vault:create", { password: A, confirm: A });
  const before = read(vf());
  fs.mkdirSync(vf("news-admin.vault.tmp"));                                               // makes the atomic write fail
  assert.ok(await fail("vault:change-password", { current: A, next: B, confirm: B }));
  fs.rmdirSync(vf("news-admin.vault.tmp"));
  assert.equal(read(vf()), before);
  await call("item:add", { category: "order-wins", edition_date: DATE, text: "TEST Still Fictional Ltd \u2013 Order (fictional)." });  // session still saves with the OLD key
  await call("vault:lock");
  assert.match(await fail("vault:open", { password: B }), /wrong password/);
  await call("vault:open", { password: A });
});

// ------------------------------------------------------------------------------------------------ existing vaults
test("compatibility: the previous build's (0.2.0) vault opens unchanged, and a password change re-keys it with key and sequence kept", async () => {
  const FIX_TEXT = fs.readFileSync(new URL("./fixtures/prev-build-0.2.0-vault.txt", import.meta.url), "utf8");
  const FIX_PW = "previous-build fixture password 2026", FIX_KEY = "k_b4d2335616e22447", FIX_SEQ = 1797540605177;
  const { call, fail, picks, vf, read, file, setTime } = setup(FIX_TEXT);
  const s = await call("vault:open", { password: FIX_PW });
  assert.equal(read(vf()), FIX_TEXT);                                                     // opening never rewrites it
  assert.equal(s.summary.signing_key.key_id, FIX_KEY);
  assert.equal(s.summary.last_sequence, FIX_SEQ);
  const items = s.summary.items, editions = s.summary.editions;
  const c = await call("vault:change-password", { current: FIX_PW, next: B, confirm: B });
  assert.equal(c.summary.signing_key.key_id, FIX_KEY);
  assert.equal(c.summary.last_sequence, FIX_SEQ);
  assert.equal(c.summary.items, items); assert.equal(c.summary.editions, editions);
  await attackFails(FIX_TEXT, FIX_PW, read(vf()), B, "0.2.0 vault");
  const date = "2026-12-18"; setTime(Date.UTC(2026, 11, 18, 6, 0, 0));                 // days later: the idle lock has dropped the keys
  assert.match(await fail("vault:open", { password: FIX_PW }), /wrong password/);
  await call("vault:open", { password: B });
  const r = await signToday(call, picks, file, date, "TEST Compat Fictional Ltd \u2013 Wins test order (fictional).", "compat.json");
  assert.ok(r.sequence > FIX_SEQ);
  const chk = await P1.checkEditionText(read(file("compat.json")), await P1.importTrustedKeys(JSON.parse(c.trusted_keys)), Date.UTC(2026, 11, 18, 6, 0, 0));
  assert.equal(chk.stage, "ok"); assert.equal(chk.envelope.payload.key_id, FIX_KEY);
});

test("compatibility: a vault migrated from the web News Admin re-keys away from the web vault's data key", async () => {
  const webPath = new URL("./fixtures/web-vault-v1.txt", import.meta.url).pathname, WEB_PW = "fixture-password-for-tests-only";
  const webText = fs.readFileSync(webPath, "utf8");
  const { call, picks, vf, read } = setup();
  picks.open.push(webPath);
  await call("vault:migrate-web", { password: WEB_PW });
  const migrated = read(vf());
  assert.deepEqual(Buffer.from(await rawDataKey(migrated, WEB_PW)), Buffer.from(await rawDataKey(webText, WEB_PW)));  // shared before the change (by design)
  const c = await call("vault:change-password", { current: WEB_PW, next: B, confirm: B });
  assert.equal(c.summary.signing_key.key_id, "k_a9c01a956cfd0deb");
  assert.equal(c.summary.last_sequence, 1764568800000);
  const raw = await rawDataKey(webText, WEB_PW);                                          // attacker holds the old WEB vault file
  await assert.rejects(decryptWith(raw, read(vf())));
  await assert.rejects(unwrapWith(raw, (await V.openDoc(read(vf()), B)).state.signing.current));
  assert.equal(fs.readFileSync(webPath, "utf8"), webText);                                // the web vault file is never written
});
