// StockLens News Admin - Electron main process. Offline only.
//
// Security boundaries enforced here (see docs/SECURITY.md):
//   - renderer: sandboxed, contextIsolation, no Node, no remote content, strict CSP, no navigation, no new windows, no webviews
//   - network: every request that is not the app's own app://ui/ files is cancelled at the session; DNS for every host is mapped
//     to "not found"; Chromium background networking (updates, pings, metrics, spellcheck downloads) is switched off;
//     the main process never imports a networking module and its fetch() is disabled
//   - IPC: one channel per operation, every request validated against a strict schema, sender frame checked
//   - files: only the app's data folder (fixed names) and files the owner picks in native dialogs
//   - permissions (camera, notifications, clipboard-read, ...): all denied; downloads refused
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from "electron";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createHandlers } from "./main/handlers.mjs";
import { CHANNELS } from "./main/validate.mjs";
import * as F from "./main/files.mjs";
import { createDiag } from "./main/diag.mjs";
import { createStartupGuard, EXIT, SHOW_TIMEOUT_MS } from "./main/startup.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, "ui");
const UI_FILES = Object.freeze({ "/index.html": "text/html; charset=utf-8", "/app.js": "text/javascript; charset=utf-8", "/style.css": "text/css; charset=utf-8" });
const ORIGIN = "app://ui";
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// ------------------------------------------------------------------------------------------------ before "ready"
// A packaged build refuses to start with any debugging / remote-control switch. (The fuses already disable Node's --inspect and
// NODE_OPTIONS; Chromium's own remote-debugging switches are not covered by fuses, so they are refused here.)
const FORBIDDEN_SWITCH = /^--(remote-debugging-(port|pipe|address)|remote-allow-origins|inspect(-brk|-port)?|js-flags|enable-logging|v|vmodule|proxy-server|proxy-pac-url|host-rules|host-resolver-rules|ignore-certificate-errors|disable-web-security|no-sandbox|disable-gpu-sandbox|user-data-dir|load-extension|remote-debugging-targets)(=|$)/i;
const REFUSED = app.isPackaged && process.argv.slice(1).some((a) => FORBIDDEN_SWITCH.test(a));
if (REFUSED) { process.stderr.write("StockLens News Admin: refusing to start with a debugging or security-weakening command-line switch.\n"); app.exit(EXIT.SWITCH); }
// Startup diagnostics (local file in the data folder; see main/diag.mjs). Started only AFTER the switch check, so a refused
// launch never creates anything (a refused --user-data-dir could otherwise point it at another folder).
const diag = createDiag({ write: (line) => F.appendDiagnostics(line) });
if (!REFUSED) {
  F.setDataDir(app.getPath("userData"));
  diag.log("start", { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    platform: process.platform, arch: process.arch, packaged: app.isPackaged });
}
globalThis.fetch = () => Promise.reject(new Error("network access is disabled in News Admin"));
for (const [k, v] of [["disable-background-networking"], ["disable-component-update"], ["disable-domain-reliability"], ["no-pings"],
  ["disable-breakpad"], ["disable-sync"], ["metrics-recording-only"], ["no-first-run"], ["disable-features", "AutofillServerCommunication,MediaRouter,OptimizationHints,NetworkTimeServiceQuerying,SpareRendererForSitePerProcess"],
  ["host-resolver-rules", "MAP * ~NOTFOUND"]]) app.commandLine.appendSwitch(k, v);
app.enableSandbox();
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false, stream: false } }]);
// One instance per Windows user (one vault). A second launch hands over to the running window and exits with code 0.
const GOT_LOCK = !REFUSED && app.requestSingleInstanceLock();
if (!REFUSED && !GOT_LOCK) { diag.log("single-instance-lock-not-obtained"); app.quit(); }

let win = null;
const log = (channel, outcome) => { if (!app.isPackaged) process.stdout.write("[news-admin] " + channel + " refused: " + outcome + "\n"); };
const handlers = createHandlers({
  showOpenDialog: (o) => dialog.showOpenDialog(win, o),
  showSaveDialog: (o) => dialog.showSaveDialog(win, o),
  log,
});
export const blocked = [];                                            // test visibility only (dev self-test)
const live = () => (win && !win.isDestroyed() ? win : null);
const guard = createStartupGuard({
  log: diag.log,
  show: () => { const w = live(); if (w) { if (w.isMinimized()) w.restore(); w.show(); } },
  focus: () => { const w = live(); if (w) w.focus(); },
  reload: () => { const w = live(); if (w) w.webContents.reload(); },
  lock: () => handlers.lock(),
  notify: (message) => { const w = live(); if (w) dialog.showMessageBox(w, { type: "warning", title: "StockLens News Admin", message, buttons: ["OK"] }).catch(() => {}); },
  errorBox: (title, message) => dialog.showErrorBox(title, message),
  exit: (code) => app.exit(code),
  now: () => Date.now(),
  isAppUrl: (url) => url === ORIGIN + "/index.html",
});
process.on("uncaughtException", (e) => guard.fatal(e));
process.on("unhandledRejection", (e) => guard.fatal(e));
if (GOT_LOCK) app.on("second-instance", () => guard.secondInstance());
app.on("child-process-gone", (_e, d) => guard.childGone(d));
app.on("will-quit", () => diag.log("quit"));

function hardenSession(ses) {
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (d, cb) => {
    const ok = d.url.startsWith(ORIGIN + "/") || (!app.isPackaged && d.url.startsWith("devtools://"));
    if (!ok && blocked.length < 1000) blocked.push(d.url.slice(0, 120));
    cb({ cancel: !ok });
  });
  ses.webRequest.onHeadersReceived((d, cb) => cb({ responseHeaders: { ...d.responseHeaders, "Content-Security-Policy": [CSP] } }));
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.setDisplayMediaRequestHandler((_req, cb) => cb({}));
  ses.on("will-download", (e) => e.preventDefault());
  try { ses.setSpellCheckerEnabled(false); } catch (e) { /* not available on every platform */ }
  ses.protocol.handle("app", (req) => {
    let u;
    try { u = new URL(req.url); } catch (e) { return new Response("not found", { status: 404 }); }
    const type = UI_FILES[u.pathname];
    if (u.host !== "ui" || !type || req.method !== "GET") return new Response("not found", { status: 404 });
    const body = fs.readFileSync(path.join(UI_DIR, u.pathname.slice(1)));
    return new Response(body, { status: 200, headers: { "content-type": type, "content-security-policy": CSP, "x-content-type-options": "nosniff", "cache-control": "no-store" } });
  });
}

app.on("web-contents-created", (_e, wc) => {
  wc.on("will-navigate", (e, url) => { if (url !== ORIGIN + "/index.html") e.preventDefault(); });
  wc.on("will-redirect", (e) => e.preventDefault());
  wc.on("will-attach-webview", (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-frame-navigate", (e) => { if (!e.isMainFrame || e.url !== ORIGIN + "/index.html") e.preventDefault(); });
});

function senderOk(event) {
  const f = event.senderFrame;
  return !!win && event.sender === win.webContents && !!f && f === event.sender.mainFrame && typeof f.url === "string" && f.url.startsWith(ORIGIN + "/");
}

app.whenReady().then(async () => {
  if (!GOT_LOCK) return;
  diag.log("ready");
  hardenSession(session.defaultSession);
  Menu.setApplicationMenu(null);
  for (const channel of Object.keys(CHANNELS)) {
    ipcMain.handle(channel, async (event, payload) => {
      if (!senderOk(event)) return { ok: false, error: "refused" };
      return handlers.handle(channel, payload === undefined ? {} : payload);
    });
  }
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600, show: false, title: "StockLens News Admin", autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(HERE, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, experimentalFeatures: false, webviewTag: false,
      spellcheck: false, navigateOnDragDrop: false, devTools: !app.isPackaged, safeDialogs: true, disableDialogs: true,
    },
  });
  diag.log("window-created");
  win.once("ready-to-show", () => guard.readyToShow());
  setTimeout(() => guard.timeout(), SHOW_TIMEOUT_MS);                 // show it anyway if the page never signals ready
  win.webContents.on("render-process-gone", (_e, d) => guard.rendererGone(d));
  win.webContents.on("did-fail-load", (_e, code, description, url, isMainFrame) => guard.failLoad(code, description, url, isMainFrame));
  win.on("unresponsive", () => guard.unresponsive());
  win.on("responsive", () => guard.responsive());
  setInterval(() => { if (handlers.tick() && win) win.webContents.reload(); }, 60 * 1000).unref();   // idle lock; the page then shows "locked"
  win.on("closed", () => { handlers.lock(); win = null; });
  await win.loadURL(ORIGIN + "/index.html").catch(() => {});          // a real failure is handled by did-fail-load (exit code 4)
  if (!app.isPackaged && process.env.NEWS_ADMIN_SELFTEST === "1") {
    const { runSelfTest } = await import("./main/selftest.mjs");
    await runSelfTest({ app, win, handlers, blocked, session, BrowserWindow });
  }
});
app.on("window-all-closed", () => { handlers.lock(); app.quit(); });
// never hand a URL to the operating system
try { shell.openExternal = async () => { throw new Error("disabled"); }; } catch (e) { /* read-only in some versions: the app never calls it */ }
