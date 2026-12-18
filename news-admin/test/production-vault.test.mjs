// Production readiness: what happens when the owner creates the GENUINE production vault with this build.
//  - a NEW vault makes a NEW signing key that is not any known test key, and two vaults never share a key;
//  - the private key is non-extractable once unlocked, and only ciphertext of it is ever written;
//  - the exported trusted-keys.json holds exactly the public { key_id, public_key } list, accepted by the Phase 1 deploy check;
//  - an edition signed with the new key verifies with that exported list and NOT with any test key;
//  - a TEST vault (known test key) is marked as TEST and its list is offered only as TEST-ONLY-trusted-keys.json;
//  - the deploy check refuses that test list.
// No real vault, password or key is used: every vault here is a throwaway in a temporary folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as P1 from "../../shared/edition.js";
import { createHandlers } from "../app/main/handlers.mjs";
import * as F from "../app/main/files.mjs";
import { KNOWN_TEST_KEYS, isTestKey } from "../app/core/test-keys.mjs";
import { KNOWN_TEST_KEYS as TOOL_TEST_KEYS } from "../../tools/known-test-keys.mjs";
import { render } from "../../tools/render-wrangler.mjs";
import { makeDocx, SAMPLE_BLOCKS } from "./helpers.mjs";

const PW = "a fresh production-style password 2026";
const NOW = Date.UTC(2026, 11, 9, 13, 0, 0);
const TOML = fs.readFileSync(new URL("../../worker/wrangler.toml", import.meta.url), "utf8");
const DEPLOY = { NEWS_PUBLISHING: "false", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  NEWS_PAGES_PROJECT: "stocklens-news-feed", NEWS_FEED_URL: "https://stocklens-news-feed.pages.dev" };

function setup(existingVaultText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-prod-"));
  F.setDataDir(path.join(dir, "userData"));
  if (existingVaultText !== undefined) fs.writeFileSync(path.join(F.dataDir(), "news-admin.vault"), existingVaultText);
  const picks = { open: [], save: [] }, saveTitles = [], logs = [];
  const h = createHandlers({
    clock: () => NOW,
    showOpenDialog: async () => { const p = picks.open.shift(); return p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }; },
    showSaveDialog: async (o) => { saveTitles.push(o); const p = picks.save.shift(); return p ? { canceled: false, filePath: p } : { canceled: true }; },
    log: (c, o) => logs.push(c + " " + o),
  });
  const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(r.error); return r.data; };
  return { dir, h, call, picks, saveTitles, logs, file: (n) => path.join(dir, n) };
}

test("the app's test-key list equals the deploy check's list", () => {
  assert.deepEqual({ ...KNOWN_TEST_KEYS }, { ...TOOL_TEST_KEYS });
  assert.ok(isTestKey("k_ff67c915e6b1ec5a"));                    // the Windows test kit's key
  assert.ok(!isTestKey("__proto__") && !isTestKey("constructor"));
});

test("a NEW vault gets a NEW signing key: not a test key, non-extractable, and the export is the public list only", async () => {
  const { h, call, picks, saveTitles, file, dir } = setup();
  const s = await call("vault:create", { password: PW, confirm: PW });
  const k = s.summary.signing_key;
  assert.match(k.key_id, /^k_[0-9a-f]{16}$/);
  assert.equal(k.test_key, false);
  assert.ok(!isTestKey(k.key_id));
  assert.equal(h._session.signer.privateKey.extractable, false);           // usable for signing only, never readable
  assert.deepEqual(h._session.signer.privateKey.usages, ["sign"]);
  picks.save.push(file("trusted-keys.json"));
  assert.deepEqual(await call("key:export-trusted"), { saved: true, file: "trusted-keys.json" });
  assert.equal(saveTitles.at(-1).defaultPath, "trusted-keys.json");
  assert.doesNotMatch(saveTitles.at(-1).title, /TEST/);
  const text = fs.readFileSync(file("trusted-keys.json"), "utf8");
  const list = JSON.parse(text);
  assert.deepEqual(list, [{ key_id: k.key_id, public_key: k.public_key }]);
  assert.deepEqual(Object.keys(list[0]), ["key_id", "public_key"]);
  await P1.importTrustedKeys(list);                                         // key_id really is the hash of that public key
  assert.doesNotMatch(text, /wrapped|private|PRIVATE|"d"|salt|iv|password/i);
  assert.ok(!text.includes(PW));
  // the vault file on disk holds the key only wrapped (ciphertext), never the password
  const vault = fs.readFileSync(path.join(dir, "userData", "vault", "news-admin.vault"), "utf8");
  assert.ok(!vault.includes(PW));
  assert.doesNotMatch(vault, /BEGIN [A-Z ]*PRIVATE KEY|"d"\s*:/);
  // the Phase 1 deploy check accepts exactly this file's content as NEWS_TRUSTED_KEYS
  const r = await render(TOML, { ...DEPLOY, NEWS_TRUSTED_KEYS: text.trim() });
  assert.deepEqual(r.problems, []);
});

test("two new vaults never share a signing key", async () => {
  const ids = new Set(), pubs = new Set();
  for (let i = 0; i < 3; i++) {
    const { call } = setup();
    const k = (await call("vault:create", { password: PW, confirm: PW })).summary.signing_key;
    ids.add(k.key_id); pubs.add(k.public_key);
  }
  assert.equal(ids.size, 3);
  assert.equal(pubs.size, 3);
});

test("an edition signed by the new vault verifies with its exported list and with no test key", async () => {
  const { call, picks, file } = setup();
  await call("vault:create", { password: PW, confirm: PW });
  picks.open.push((fs.writeFileSync(file("d.docx"), makeDocx(SAMPLE_BLOCKS)), file("d.docx")));
  await call("import:docx", { edition_date: null });
  for (const it of await call("items:list", { edition_date: "2026-12-09", status: null })) {
    await call("item:update", { id: it.id, fields: { rights: "own-wording" } });
    await call("item:approve", { id: it.id });
  }
  picks.save.push(file("ed.json"));
  assert.equal((await call("edition:sign", { edition_date: "2026-12-09", confirm: true })).signed, true);
  picks.save.push(file("trusted-keys.json"));
  await call("key:export-trusted");
  const ed = fs.readFileSync(file("ed.json"), "utf8");
  const own = await P1.importTrustedKeys(JSON.parse(fs.readFileSync(file("trusted-keys.json"), "utf8")));
  assert.equal((await P1.checkEditionText(ed, own, NOW)).stage, "ok");
  // the Windows test kit's public key (EXPECTED-trusted-keys.json) must not verify it
  const kit = await P1.importTrustedKeys([{ key_id: "k_ff67c915e6b1ec5a", public_key: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAeaGic5+QLBRPpR3LfS0p0pSVxaF0qgG6BIKfyCzYPUNFrUlqyOf0qMPBGaYbQcCyter4v5Z/Yq6JzJz8aRm9A==" }]);
  assert.notEqual((await P1.checkEditionText(ed, kit, NOW)).stage, "ok");
});

test("a TEST vault is marked TEST, its list is offered only as TEST-ONLY-trusted-keys.json, and deployment refuses it", async () => {
  const text = fs.readFileSync(new URL("./fixtures/prev-build-0.2.0-vault.txt", import.meta.url), "utf8");
  const { call, picks, saveTitles, file } = setup(text);
  const s = await call("vault:open", { password: "previous-build fixture password 2026" });
  assert.equal(s.summary.signing_key.key_id, "k_b4d2335616e22447");
  assert.equal(s.summary.signing_key.test_key, true);
  picks.save.push(file("TEST-ONLY-trusted-keys.json"));
  await call("key:export-trusted");
  assert.equal(saveTitles.at(-1).defaultPath, "TEST-ONLY-trusted-keys.json");
  assert.match(saveTitles.at(-1).title, /TEST ONLY/);
  const list = fs.readFileSync(file("TEST-ONLY-trusted-keys.json"), "utf8").trim();
  const r = await render(TOML, { ...DEPLOY, NEWS_TRUSTED_KEYS: list });
  assert.match(r.problems.join(" "), /k_b4d2335616e22447 is a TEST key/);
  assert.equal(r.text, undefined);
});
