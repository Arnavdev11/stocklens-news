// UI regression: the CURRENT app opens a vault created by the PREVIOUS build (fixture made by v0.2.0 at 821449d through its UI),
// placed in the data folder exactly where the app keeps it. Also the read-only "Check vault files" works while locked.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIX = path.join(STAGE, "test-electron", "fixtures", "prev-build-0.2.0-vault.txt");
let app, page, tmp, vaultFile, original;

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "na-compat-ui-"));
  fs.mkdirSync(path.join(tmp, "ud", "vault"), { recursive: true });
  vaultFile = path.join(tmp, "ud", "vault", "news-admin.vault");
  original = fs.readFileSync(FIX, "utf8");
  fs.writeFileSync(vaultFile, original);
  app = await electron.launch({ executablePath: path.join(STAGE, "node_modules/electron/dist/electron"), args: [STAGE, "--user-data-dir=" + path.join(tmp, "ud")], env: { ...process.env, NODE_OPTIONS: "" } });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
});
after(async () => { if (app) await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test("current app: read-only check, then opens the previous build's vault with its password; key and sequence preserved", async () => {
  await page.locator("#vault-locked:not(.hidden)").waitFor();
  await page.click("#check-btn");
  await page.locator("#check-out table").waitFor();
  const check = await page.locator("#check-out").innerText();
  assert.match(check, /news-admin\.vault/);
  assert.match(check, /[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}/);
  assert.equal(fs.readFileSync(vaultFile, "utf8"), original);                         // the check changed nothing
  await page.fill("#open-pw", "previous-build fixture password 2026");
  await page.click("#open-btn");
  await page.locator("#vault-open:not(.hidden)").waitFor({ timeout: 20000 });
  const line = await page.locator("#status-line").innerText();
  assert.match(line, /signing key k_b4d2335616e22447/);
  assert.match(line, /2 items, 2 approved, 1 signed editions/);
  assert.match(await page.locator("#key-facts").innerText(), /1797540605177/);
  await page.click("#lock-btn");
  await page.locator("#vault-locked:not(.hidden)").waitFor();
  assert.equal(fs.readFileSync(vaultFile, "utf8"), original);                         // opening and locking wrote nothing
});
