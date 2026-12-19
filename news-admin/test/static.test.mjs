// Static checks of the app source: no networking or process-spawning modules, no unsafe DOM APIs, the preload's channel list
// equals the validator's, the window settings are the hardened ones, and no file in news-admin/ holds key material.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHANNELS } from "../app/main/validate.mjs";

const NA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function walk(d, out = []) { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); fs.statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; }
const appFiles = walk(path.join(NA, "app")).filter((f) => /\.(mjs|cjs|js)$/.test(f));
const read = (f) => fs.readFileSync(f, "utf8");

test("no company-name extraction anywhere in the app", () => {
  assert.equal(fs.existsSync(path.join(NA, "app", "core", "company.mjs")), false);
  for (const f of appFiles) assert.doesNotMatch(read(f), /extractCompany|company_auto/, path.relative(NA, f));
});

test("app code imports no networking, process or native-addon modules", () => {
  const banned = /from\s+["'](node:)?(net|http|https|http2|dgram|tls|dns|child_process|cluster|worker_threads|inspector|vm)["']|require\(["'](node:)?(net|http|https|http2|dgram|tls|dns|child_process)["']\)|\bnet\.request\b|from\s+["']electron["'].*\bnet\b|\.node["']/;
  for (const f of appFiles) assert.doesNotMatch(read(f), banned, path.relative(NA, f));
});

test("renderer code uses no innerHTML / eval / Function / document.write; preload exposes one function", () => {
  for (const f of walk(path.join(NA, "app", "ui")).filter((x) => x.endsWith(".js"))) {
    const s = read(f);
    assert.doesNotMatch(s, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(|setTimeout\(\s*["'`]/, f);
  }
  const pre = read(path.join(NA, "app", "preload.cjs"));
  assert.match(pre, /exposeInMainWorld\("newsAdmin", Object\.freeze\(\{\s*call\(/);
  assert.doesNotMatch(pre, /ipcRenderer\.(on|send|sendSync)\b|exposeInMainWorld\([^)]*ipcRenderer/);
  const listed = [...pre.matchAll(/"([a-z]+:[a-z-]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(listed, Object.keys(CHANNELS).sort());
});

test("main process: hardened window, session and switches are present", () => {
  const m = read(path.join(NA, "app", "main.mjs"));
  for (const s of ["sandbox: true", "contextIsolation: true", "nodeIntegration: false", "nodeIntegrationInWorker: false", "nodeIntegrationInSubFrames: false", "webviewTag: false",
    "webSecurity: true", "allowRunningInsecureContent: false", "app.enableSandbox()", "setPermissionRequestHandler", "setPermissionCheckHandler", "will-navigate",
    "setWindowOpenHandler", "will-attach-webview", "onBeforeRequest", "host-resolver-rules", "disable-background-networking", "requestSingleInstanceLock", "senderOk(event)",
    "FORBIDDEN_SWITCH", "will-download"]) assert.ok(m.includes(s), "missing: " + s);
  assert.doesNotMatch(m, /nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false/);
});

test("no private key material or secrets in any news-admin file (the web-vault fixture is encrypted test data)", () => {
  for (const f of walk(NA)) {
    if (f.includes(path.sep + "node_modules" + path.sep)) continue;
    const s = read(f);
    assert.doesNotMatch(s, new RegExp("BEGIN [A-Z ]*" + "PRIVATE KEY"), f);
    assert.doesNotMatch(s, /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/, f);
    if (!f.endsWith("web-vault-v1.txt")) assert.doesNotMatch(s, /"wrapped_private"\s*:\s*"[A-Za-z0-9+/=]{40,}"/, f);
  }
});
