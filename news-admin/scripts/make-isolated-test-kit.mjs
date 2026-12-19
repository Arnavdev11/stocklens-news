#!/usr/bin/env node
// Builds a DISPOSABLE, fictional test kit for the Windows "offline signing + Phase 1 Sender verification" test.
// Nothing here touches the owner's real vault: the kit's vault is created in a temporary folder by the app's own code,
// with a throwaway signing key and a published test-only password. Phase 1 code is used as-is (sender/build.js).
//
//   node news-admin/scripts/make-isolated-test-kit.mjs <out-dir>
//
// Output:
//   NewsAdmin-TEST-vault.vault         encrypted test vault (password in README-TEST.txt), empty, with a throwaway signing key
//   TEST-items.csv                     3 fictional items for import
//   EXPECTED-trusted-keys.json         the test vault's PUBLIC key (to compare with the export)
//   Sender-TEST-key.html               Phase 1 Sender built with the test vault's public key, submit address http://127.0.0.1:9
//   Sender-WRONG-key.html              Phase 1 Sender built with an UNRELATED public key (must reject the test editions)
//   README-TEST.txt                    password, key ids, file list
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { createHandlers } from "../app/main/handlers.mjs";
import * as F from "../app/main/files.mjs";

export const TEST_PASSWORD = "TEST-ONLY fictional vault 2026";
// a placeholder submit address on the loopback interface (port 9, "discard"): the Sender can never reach the internet,
// and nothing listens there, so even an accidental Send just fails locally
export const PLACEHOLDER_SUBMIT = "http://127.0.0.1:9";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.resolve(process.argv[2] || "NewsAdminTestKit");
fs.mkdirSync(out, { recursive: true });

async function makeVault() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "na-kit-"));
  F.setDataDir(path.join(tmp, "userData"));
  const saves = [];
  const h = createHandlers({ showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: false, filePath: saves.shift() }) });
  const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(ch + ": " + r.error); return r.data; };
  const st = await call("vault:create", { password: TEST_PASSWORD, confirm: TEST_PASSWORD });
  return { tmp, call, saves, st };
}

const a = await makeVault();
a.saves.push(path.join(out, "NewsAdmin-TEST-vault.vault"));
await a.call("vault:backup");
a.saves.push(path.join(out, "EXPECTED-trusted-keys.json"));
await a.call("key:export-trusted");
const keyA = a.st.summary.signing_key.key_id;

const b = await makeVault();                                    // an unrelated vault: only its PUBLIC key is used
const wrongKeys = path.join(b.tmp, "wrong-keys.json");
b.saves.push(wrongKeys);
await b.call("key:export-trusted");
const keyB = b.st.summary.signing_key.key_id;

const build = (keys, file) => execFileSync(process.execPath, [path.join(REPO, "sender", "build.js"), "--submit-url", PLACEHOLDER_SUBMIT, "--allow-insecure-loopback",
  "--trusted-keys", keys, "--out", path.join(out, file)], { stdio: "pipe" });
build(path.join(out, "EXPECTED-trusted-keys.json"), "Sender-TEST-key.html");
build(wrongKeys, "Sender-WRONG-key.html");

const D = "\u2013";
fs.writeFileSync(path.join(out, "TEST-items.csv"), [
  "Headline,NSE Symbol,Category,Source",
  '"TEST Alpha Fictional Rail Ltd ' + D + ' Wins \u20b9100 Cr order for 10 test coaches (fictional).",TESTALPHA,Order Wins,Fictional test source A',
  '"TEST Beta Fictional Power Ltd ' + D + ' Bags 50 MW test solar contract (fictional).",,Credit Ratings,',
  '"TEST Gamma Fictional Bank Ltd ' + D + ' Approves fictional \u20b910 Cr test issue (fictional).",,,',
].join("\r\n") + "\r\n");

const sha = (f) => createHash("sha256").update(fs.readFileSync(path.join(out, f))).digest("hex");
const files = ["NewsAdmin-TEST-vault.vault", "TEST-items.csv", "EXPECTED-trusted-keys.json", "Sender-TEST-key.html", "Sender-WRONG-key.html"];
fs.writeFileSync(path.join(out, "README-TEST.txt"), [
  "StockLens News Admin - DISPOSABLE TEST KIT (fictional data only)",
  "",
  "Test vault password (test only; this vault and key are throwaway): " + TEST_PASSWORD,
  "Test vault signing key id:      " + keyA,
  "Wrong-key Sender trusts only:   " + keyB + "   (unrelated key; must reject the test editions)",
  "Sender submit address:          " + PLACEHOLDER_SUBMIT + "   (placeholder on this computer only; never press Send)",
  "",
  "Never put these keys in NEWS_TRUSTED_KEYS. Never use this kit in your real Windows account.",
  "",
  "SHA-256 of the kit files:",
  ...files.map((f) => "  " + sha(f) + "  " + f),
  "",
].join("\r\n"));
for (const t of [a.tmp, b.tmp]) fs.rmSync(t, { recursive: true, force: true });
console.log(JSON.stringify({ out, test_key: keyA, wrong_key: keyB, files }));
