// Electron end-to-end REGRESSION (audit D1, D2) on the real app, OS sandbox active (run by scripts/test-electron.sh):
//   - a second launch exits with code 0 and brings the running window forward (it is logged by both instances);
//   - a renderer crash locks the vault, reloads the window, shows a notice and is logged; the app keeps working;
//   - the startup log never contains the password, key material or news text.
// Fictional data and a throwaway password only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const STAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ELECTRON = path.join(STAGE, "node_modules/electron/dist/electron");
const PW = "startup test throwaway password 9";
const NEWS = "TEST Startup Fictional Ltd \u2013 Wins test order (fictional).";
let app, tmp, ud;
const logText = () => { try { return fs.readFileSync(path.join(ud, "vault", "news-admin-startup.log"), "utf8"); } catch (e) { return ""; } };
const inWindow = (js) => app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(js), js);
async function until(fn, ms = 20000) { const end = Date.now() + ms; for (;;) { try { const v = await fn(); if (v) return v; } catch (e) { /* not yet */ } if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 250)); } }

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "na-start-")); ud = path.join(tmp, "ud");
  app = await electron.launch({ executablePath: ELECTRON, args: [STAGE, "--user-data-dir=" + ud], env: { ...process.env, NODE_OPTIONS: "" } });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
});
after(async () => { if (app) await app.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); });

test("D2: startup is logged (start, ready, window created and shown) with versions only", async () => {
  const t = await until(() => (/window-shown via=(ready|timeout)/.test(logText()) ? logText() : null));
  assert.match(t, / start .*electron=\d+\.\d+\.\d+.*packaged=no/);
  assert.match(t, / ready\n/); assert.match(t, / window-created\n/);
});

test("D1: a second launch exits with code 0 and brings the running window forward", async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  const started = Date.now();
  const code = await new Promise((resolve, reject) => {
    const p = spawn(ELECTRON, [STAGE, "--user-data-dir=" + ud], { env: { ...process.env, NODE_OPTIONS: "" }, stdio: "ignore" });
    const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("the second launch did not exit")); }, 30000);
    p.on("exit", (c) => { clearTimeout(timer); resolve(c); });
  });
  assert.equal(code, 0);
  assert.ok(Date.now() - started < 30000);
  await until(() => logText().includes("second-launch-received"));
  const t = logText();
  assert.match(t, /single-instance-lock-not-obtained/);                 // written by the second launch
  assert.match(t, /second-launch-received/);                            // written by the running instance
  const state = await until(() => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return w.isVisible() && !w.isMinimized() ? { n: BrowserWindow.getAllWindows().length } : null; }));
  assert.equal(state.n, 1);                                             // still exactly one window, restored
});

test("D2: a renderer crash locks the vault, reloads the window and shows a notice; the app keeps working", async () => {
  await app.evaluate(({ dialog }) => { globalThis.__notices = []; dialog.showMessageBox = async (_w, o) => { globalThis.__notices.push(o.message); return { response: 0 }; }; });
  const created = await inWindow(`window.newsAdmin.call("vault:create", { password: ${JSON.stringify(PW)}, confirm: ${JSON.stringify(PW)} })`);
  assert.equal(created.ok, true);
  assert.equal((await inWindow(`window.newsAdmin.call("item:add", { category: "order-wins", edition_date: "2026-12-18", text: ${JSON.stringify(NEWS)} })`)).ok, true);
  assert.equal((await inWindow(`window.newsAdmin.call("app:status", {})`)).data.unlocked, true);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  await until(() => logText().includes("renderer-gone"));
  const st = await until(async () => { const r = await inWindow(`window.newsAdmin.call("app:status", {})`); return r && r.ok ? r.data : null; });
  assert.equal(st.unlocked, false);                                     // keys dropped
  assert.equal(st.vault_exists, true);
  const notices = await until(() => app.evaluate(() => (globalThis.__notices.length ? globalThis.__notices : null)));
  assert.match(notices[0], /reloaded.*vault was locked/s);
  assert.equal((await inWindow(`window.newsAdmin.call("vault:open", { password: ${JSON.stringify(PW)} })`)).ok, true);   // still works
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  assert.match(logText(), / renderer-gone count=1 exitCode=-?\d+ reason=[a-z-]+\n/);
});

test("the startup log holds no password, key material, news text or file paths", async () => {
  const t = logText();
  assert.ok(t.length > 0);
  for (const secret of [PW, "TEST Startup", "Fictional", "wrapped", "ciphertext", "BEGIN", ud, tmp, os.homedir()]) assert.ok(!t.includes(secret), secret);
  for (const line of t.trim().split("\n")) assert.match(line, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z [a-z-]+( [a-zA-Z]+=[A-Za-z0-9._:-]+)*$/, line);
});
