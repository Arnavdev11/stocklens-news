// Backward compatibility: a vault CREATED BY THE PREVIOUS BUILD (v0.2.0 at commit 821449d, the app behind the earlier .exe,
// driven through its real Electron UI) must open in the current build with the same signing key and sequence number.
// Fixture: test/fixtures/prev-build-0.2.0-vault.txt (synthetic content, throwaway test key; password below is test-only).
// Also: the read-only vault check never writes and identifies password changes without the password.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as P1 from "../../shared/edition.js";
import * as V from "../app/core/vault.mjs";
import * as S from "../app/core/store.mjs";
import { createHandlers } from "../app/main/handlers.mjs";
import * as F from "../app/main/files.mjs";

const FIX = new URL("./fixtures/prev-build-0.2.0-vault.txt", import.meta.url);
const FIX_PW = "previous-build fixture password 2026";
const FIX_KEY = "k_b4d2335616e22447", FIX_SEQ = 1797540605177;

function dataDirWith(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-compat-"));
  F.setDataDir(path.join(dir, "userData"));
  if (text !== undefined) fs.writeFileSync(path.join(F.dataDir(), "news-admin.vault"), text);
  const picks = { open: [], save: [] };
  const h = createHandlers({ showOpenDialog: async () => ({ canceled: false, filePaths: [picks.open.shift()] }), showSaveDialog: async () => ({ canceled: false, filePath: picks.save.shift() }) });
  const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(r.error); return r.data; };
  return { dir, h, call, picks, vaultPath: path.join(F.dataDir(), "news-admin.vault") };
}

test("vault created by the previous build opens in this build: same signing key, same sequence, same data", async () => {
  const text = fs.readFileSync(FIX, "utf8");
  const o = await V.openDoc(text, FIX_PW);
  S.checkState(o.state);
  assert.equal(o.state.signing.current.key_id, FIX_KEY);
  assert.equal(o.state.last_sequence, FIX_SEQ);
  assert.equal(o.state.signing.current.last_sequence, FIX_SEQ);
  assert.equal(o.state.editions.length, 1);
  assert.equal(o.state.items.length, 2);
  assert.ok(o.state.items.every((i) => i.nse_symbol === "FIXTURE" && i.company === "Fixture Rail" && i.status === "approved"));
  const signer = await V.unlockSigningKey(o.key, o.state.signing.current);
  assert.equal(signer.keyId, FIX_KEY);
  assert.equal(signer.privateKey.extractable, false);
  await assert.rejects(V.openDoc(text, FIX_PW + "x"), /wrong password/);
  // the edition the previous build signed verifies with the vault's public key
  const ed = fs.readFileSync(new URL("./fixtures/prev-build-0.2.0-edition.txt", import.meta.url), "utf8");
  const env = JSON.parse(ed);
  const chk = await P1.checkEditionText(ed, await P1.importTrustedKeys(S.trustedKeys(o.state)), P1.stampMs(env.payload.signed_at) + 60000);
  assert.equal(chk.stage, "ok", chk.problems.join(" "));
  assert.equal(env.payload.sequence, FIX_SEQ);
});

test("through the app's IPC: opening the previous build's vault does not modify it; new signing continues the sequence", async () => {
  const text = fs.readFileSync(FIX, "utf8");
  const { call, picks, dir, vaultPath } = dataDirWith(text);
  const s = await call("vault:open", { password: FIX_PW });
  assert.equal(s.summary.signing_key.key_id, FIX_KEY);
  assert.equal(s.summary.last_sequence, FIX_SEQ);
  await call("vault:lock");
  assert.equal(fs.readFileSync(vaultPath, "utf8"), text);                     // open + lock wrote nothing
  await call("vault:open", { password: FIX_PW });
  const st = await call("app:status");
  const r = await call("import:paste", { category: "credit-ratings", edition_date: st.today, text: "Compat Ltd \u2013 New build item." });
  await call("item:update", { id: r.items[0].id, fields: { rights: "own-wording" } });
  await call("item:approve", { id: r.items[0].id });
  picks.save.push(path.join(dir, "new.json"));
  const sg = await call("edition:sign", { edition_date: st.today, confirm: true });
  assert.ok(sg.sequence > FIX_SEQ, "sequence must continue above the previous build's");
  const chk = await P1.checkEditionText(fs.readFileSync(path.join(dir, "new.json"), "utf8"), await P1.importTrustedKeys(JSON.parse(st.trusted_keys)), Date.now());
  assert.equal(chk.stage, "ok");
  assert.equal(chk.envelope.payload.key_id, FIX_KEY);                         // still the same signing key
});

test("read-only vault check: no password, no writes; identifies a password change; a pre-change backup keeps the old lock", async () => {
  const { call, picks, dir, vaultPath } = dataDirWith();
  await call("vault:create", { password: "first password 2026 ok", confirm: "first password 2026 ok" });
  await call("import:paste", { category: "order-wins", edition_date: (await call("app:status")).today, text: "Check Ltd \u2013 order." });
  let c = await call("vault:check");
  const ids = Object.fromEntries(c.files.map((f) => [f.name, f.lock_id]));
  assert.ok(ids["news-admin.vault"] && ids["news-admin.vault"] === ids["news-admin.vault.prev"]);   // ordinary saves keep the lock
  picks.save.push(path.join(dir, "before-change.vault"));
  await call("vault:backup");
  await call("vault:change-password", { current: "first password 2026 ok", next: "second password 2026 ok", confirm: "second password 2026 ok" });
  await call("vault:lock");
  const before = { text: fs.readFileSync(vaultPath, "utf8"), mtime: fs.statSync(vaultPath).mtimeMs };
  c = await call("vault:check");                                               // works while LOCKED
  const after = Object.fromEntries(c.files.map((f) => [f.name, f]));
  assert.notEqual(after["news-admin.vault"].lock_id, ids["news-admin.vault"]); // password changed -> different lock id
  assert.equal(after["news-admin.vault.prev"].lock_id, ids["news-admin.vault"]);// the save before the change still has the old one
  picks.open.push(path.join(dir, "before-change.vault"));
  const b = await call("vault:check-file");
  assert.equal(b.lock_id, ids["news-admin.vault"]);                             // backup made before the change: old lock
  assert.equal(fs.readFileSync(vaultPath, "utf8"), before.text);                // the check wrote nothing
  assert.equal(fs.statSync(vaultPath).mtimeMs, before.mtime);
  const all = JSON.stringify(c) + JSON.stringify(b);
  assert.ok(!all.includes("first password") && !all.includes("second password") && !/wrapped_private|ciphertext/.test(all));
  // and the meaning holds: the old password opens the old-lock backup, the new password opens the vault
  await assert.rejects(V.openDoc(fs.readFileSync(vaultPath, "utf8"), "first password 2026 ok"), /wrong password/);
  await V.openDoc(fs.readFileSync(path.join(dir, "before-change.vault"), "utf8"), "first password 2026 ok");
  await V.openDoc(fs.readFileSync(vaultPath, "utf8"), "second password 2026 ok");
});

test("vault check describes the previous build's vault, a web vault, and damaged files without opening them", async () => {
  const d1 = await V.describeDoc(fs.readFileSync(FIX, "utf8"));
  assert.equal(d1.ok, true); assert.equal(d1.format, "stocklens-news-admin-desktop"); assert.match(d1.lock_id, /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
  assert.equal(d1.last_saved, "2026-12-18T02:20:05+05:30");
  const d2 = await V.describeDoc(fs.readFileSync(new URL("./fixtures/web-vault-v1.txt", import.meta.url), "utf8"));
  assert.equal(d2.format, "stocklens-news-admin-web");
  assert.equal((await V.describeDoc("{not json")).ok, false);
  const doc = JSON.parse(fs.readFileSync(FIX, "utf8")); doc.key.wrapped = "AAAA";
  assert.match((await V.describeDoc(JSON.stringify(doc))).problem, /damaged/);
});
