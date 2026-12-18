// Electron end-to-end tests: the real app (unpackaged, from the staging folder) driven through its UI with Playwright.
// Run by scripts/test-electron.sh as an UNPRIVILEGED user, so Chromium's OS sandbox is active. Native dialogs are replaced in
// the main process (test only) to "pick" files in a temporary folder.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";
import * as P1 from "../app/core/phase1-edition.mjs";
import { makeDocx, SAMPLE_BLOCKS } from "./helpers.mjs";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PW = "ui test vault password 77";
const TODAY = P1.istDate(Date.now());
const TITLE_DATE = (() => { const [y, m, d] = TODAY.split("-").map(Number); return d + " " + ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1] + " " + y; })();
let app, page, tmp;

async function pick(kind, p) {
  await app.evaluate(({ dialog }, [kind, p]) => {
    if (kind === "open") dialog.showOpenDialog = async () => ({ canceled: !p, filePaths: p ? [p] : [] });
    else dialog.showSaveDialog = async () => ({ canceled: !p, filePath: p || undefined });
  }, [kind, p]);
}
const text = (sel) => page.locator(sel).innerText();
async function waitMsg(re) {
  try { await page.locator("#message").filter({ hasText: re }).waitFor({ timeout: 20000 }); }
  catch (e) { throw new Error("expected message " + re + "; the page shows: " + (await page.locator("#message").innerText().catch(() => "(none)"))); }
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "na-ui-"));
  app = await electron.launch({ executablePath: path.join(STAGE, "node_modules/electron/dist/electron"), args: [STAGE, "--user-data-dir=" + path.join(tmp, "ud")],
    env: { ...process.env, NODE_OPTIONS: "" } });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
});
after(async () => { if (app) await app.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test("window security settings and renderer isolation", async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const p = w.webContents.getLastWebPreferences(); return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webviewTag: p.webviewTag, url: w.webContents.getURL() }; });
  assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, url: "app://ui/index.html" });
  const r = await page.evaluate(() => ({ require: typeof require, process: typeof process, keys: Object.keys(window.newsAdmin), frozen: Object.isFrozen(window.newsAdmin) }));
  assert.deepEqual(r, { require: "undefined", process: "undefined", keys: ["call"], frozen: true });
  const csp = await page.evaluate(() => document.querySelector('meta[http-equiv="Content-Security-Policy"]').content);
  assert.match(csp, /default-src 'none'/);
  assert.equal(await page.evaluate(() => String(window.open("https://example.com"))), "null");      // new windows refused
  // a second window (even with the same preload) cannot use the IPC channels: the sender is checked
  const spoof = await app.evaluate(async ({ BrowserWindow, app: a }) => {
    const w = new BrowserWindow({ show: false, webPreferences: { preload: a.getAppPath() + "/app/preload.cjs", sandbox: true, contextIsolation: true } });
    await w.loadURL("app://ui/index.html").catch(() => {});
    const res = await w.webContents.executeJavaScript("window.newsAdmin ? window.newsAdmin.call('app:status', {}) : {ok:false,error:'no bridge'}").catch((e) => ({ ok: false, error: "x" }));
    w.destroy();
    return res;
  });
  assert.deepEqual(spoof, { ok: false, error: "refused" });         // it has the bridge, but the main process refuses its frame
  // malformed IPC requests from the page are refused
  assert.equal((await page.evaluate(() => window.newsAdmin.call("vault:open", { password: "x", extra: 1 }))).ok, false);
  assert.equal((await page.evaluate(() => window.newsAdmin.call("fs:read", { path: "/etc/passwd" }))).error, "refused");
});

test("create the vault, import a Word document, review, approve, sign, lock", async () => {
  await page.fill("#create-pw", PW); await page.fill("#create-pw2", PW);
  await page.click("#create-btn");
  await waitMsg(/Vault and signing key created/);
  const keyId = await text("#key-facts");
  assert.match(keyId, /k_[0-9a-f]{16}/);
  const trusted = JSON.parse(await page.inputValue("#trusted"));

  // the document's title carries today's date (an edition must be dated within the last 30 days to be signed)
  const blocks = SAMPLE_BLOCKS.map((b, i) => (i === 0 ? ["p", "Corporate Announcements \u2013 " + TITLE_DATE] : b));
  const docx = path.join(tmp, "today.docx"); fs.writeFileSync(docx, makeDocx(blocks));
  await page.click('#tabs button[data-tab="import"]');
  await pick("open", docx);
  await page.click("#imp-docx-btn");
  await page.locator("#imp-report").filter({ hasText: "7 item(s) imported" }).waitFor();
  assert.match(await text("#imp-report"), /2 held back/);
  assert.match(await text("#imp-report"), /Expansion \/ Capex: Example Cement/);

  await page.click("#imp-report button");                        // "Review these items"
  await page.locator("#rev-list .item").first().waitFor();
  assert.equal(await page.locator("#rev-list .item").count(), 7);
  assert.match(await page.locator("#rev-list .item").first().innerText(), /needs-check/);
  // approving with needs-check is refused
  await page.locator("#rev-list .item").first().locator("button", { hasText: "Approve" }).click();
  await waitMsg(/needs-check/);
  for (let i = 0; i < 7; i++) {
    const card = page.locator("#rev-list .item.draft").first();
    await card.locator("select.f-rights").selectOption("own-wording");
    await card.locator("button", { hasText: "Approve" }).click();
    await page.locator("#rev-list .item.approved").nth(i).waitFor();
  }
  assert.equal(await page.locator("#rev-list .item.approved").count(), 7);

  await page.click('#tabs button[data-tab="edition"]');
  await page.fill("#ed-date", TODAY);
  await page.click("#ed-preview-btn");
  await page.locator("#ed-preview").filter({ hasText: "Next sequence" }).waitFor();
  const signBtn = page.locator("#ed-preview button", { hasText: "Sign and save" });
  assert.equal(await signBtn.isDisabled(), true);                 // needs the confirmation box
  await page.locator("#ed-preview input[type=checkbox]").check();
  const out = path.join(tmp, "edition.json");
  await pick("save", out);
  await signBtn.click();
  await waitMsg(/Signed edition \d+ \(7 items\)/);
  const signed = fs.readFileSync(out, "utf8");
  const chk = await P1.checkEditionText(signed, await P1.importTrustedKeys(trusted), Date.now());
  assert.equal(chk.stage, "ok", chk.problems.join(" "));
  assert.equal(chk.envelope.payload.items[0].text, "Example Rail \u2013 Wins \u20b91,250 Cr order for 40 locomotives.");

  await page.click('#tabs button[data-tab="history"]');
  await page.locator("#hist-editions table").waitFor();
  assert.match(await text("#hist-editions"), /publish/);

  await page.click('#tabs button[data-tab="vault"]');
  await page.click("#lock-btn");
  await page.locator("#vault-locked:not(.hidden)").waitFor();
  assert.equal(await page.locator('#tabs button[data-tab="review"]').isDisabled(), true);
  await page.fill("#open-pw", "wrong password 12345"); await page.click("#open-btn");
  await waitMsg(/wrong password/);
  await page.fill("#open-pw", PW); await page.click("#open-btn");
  await page.locator("#vault-open:not(.hidden)").waitFor();
});

test("UI import of a real Word file using the built-in List Number style (python-docx fixture)", async () => {
  await page.click('#tabs button[data-tab="import"]');
  await page.fill("#imp-date", TODAY);
  await page.locator("#imp-docx-usedate").check();
  await pick("open", path.join(STAGE, "test-electron", "fixtures", "docx", "list-number-style.docx"));
  await page.click("#imp-docx-btn");
  await page.locator("#imp-report").filter({ hasText: "8 item(s) imported" }).waitFor({ timeout: 20000 });
  const rep = await text("#imp-report");
  assert.match(rep, /2 held back/);
  assert.match(rep, /Expansion \/ Capex: Theta Cement/);
  assert.match(rep, /explanatory text/);
  assert.doesNotMatch(rep, /not a numbered list item/);
  await page.locator("#imp-docx-usedate").uncheck();
  await page.click('#tabs button[data-tab="vault"]');
});

test("backup from the UI writes an encrypted file only", async () => {
  const out = path.join(tmp, "backup.vault");
  await pick("save", out);
  await page.click("#backup-btn");
  await waitMsg(/Encrypted backup saved/);
  const b = fs.readFileSync(out, "utf8");
  assert.equal(JSON.parse(b).format, "stocklens-news-admin-desktop");
  assert.doesNotMatch(b, /Example Rail|wrapped_private/);
});

test("navigation away from the app is refused (last: leaves the page with a cancelled navigation)", async () => {
  await page.evaluate(() => { location.href = "https://example.com/"; });
  await new Promise((r) => setTimeout(r, 800));
  const url = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getURL());
  assert.equal(url, "app://ui/index.html");
  const loaded = await app.evaluate(async ({ BrowserWindow }) => { try { await BrowserWindow.getAllWindows()[0].webContents.loadURL("https://example.com/"); return "loaded"; } catch (e) { return "refused"; } });
  assert.equal(loaded, "refused");
});
