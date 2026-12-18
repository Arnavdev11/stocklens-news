// REGRESSION (audit D1, D2): a second launch must bring the running window forward (not exit silently); a window that never
// signals ready must still be shown; renderer failures, page-load failures and main-process errors are handled and logged;
// the startup log can never contain secrets. The Electron wiring is tested in test-electron/startup.test.mjs and in the
// packaged-build test; here every decision is tested directly.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDiag, formatLine, token, EVENTS, LOG_NAME, MAX_LOG_BYTES } from "../app/main/diag.mjs";
import { createStartupGuard, EXIT, RENDERER_MAX_RESTARTS, RENDERER_WINDOW_MS, SHOW_TIMEOUT_MS } from "../app/main/startup.mjs";
import * as F from "../app/main/files.mjs";
import { createHandlers } from "../app/main/handlers.mjs";

function fakeDeps() {
  const calls = [], logs = [];
  let t = Date.UTC(2026, 11, 18, 6, 0, 0);
  const deps = {
    log: (e, d) => logs.push([e, d || {}]),
    show: () => calls.push("show"), focus: () => calls.push("focus"), reload: () => calls.push("reload"), lock: () => calls.push("lock"),
    notify: (m) => calls.push("notify:" + m), errorBox: (title, m) => calls.push("errorBox:" + m), exit: (c) => calls.push("exit:" + c),
    now: () => t, isAppUrl: (u) => u === "app://ui/index.html",
  };
  return { deps, calls, logs, tick: (ms) => { t += ms; } };
}
const events = (logs) => logs.map((l) => l[0]);

// ------------------------------------------------------------------------------------------------ D1: second launch
test("D1: a second launch brings the running window forward, even if it never became ready", () => {
  const f = fakeDeps(), g = createStartupGuard(f.deps);
  g.secondInstance();
  assert.deepEqual(f.calls, ["show", "show", "focus"]);
  assert.deepEqual(events(f.logs), ["second-launch-received", "window-shown"]);
  assert.equal(f.logs[1][1].via, "second-launch");
  g.readyToShow();                                                       // already shown: not shown again
  g.secondInstance();
  assert.deepEqual(f.calls.slice(3), ["show", "focus"]);
  assert.ok(!f.calls.some((c) => c.startsWith("exit")));
});

// ------------------------------------------------------------------------------------------------ D2: show, timeout, failures
test("D2: the window is shown once - on ready-to-show, or after the startup timeout if the page never signals ready", () => {
  const a = fakeDeps(), ga = createStartupGuard(a.deps);
  ga.readyToShow(); ga.timeout(); ga.readyToShow();
  assert.deepEqual(a.calls, ["show"]);
  assert.deepEqual(a.logs, [["window-shown", { via: "ready" }]]);
  const b = fakeDeps(), gb = createStartupGuard(b.deps);
  gb.timeout(); gb.readyToShow();
  assert.deepEqual(b.calls, ["show"]);
  assert.deepEqual(b.logs, [["window-shown", { via: "timeout" }]]);
  assert.ok(SHOW_TIMEOUT_MS >= 5000 && SHOW_TIMEOUT_MS <= 30000);
});

test("D2: a dead renderer locks the vault and reloads; repeated failures end the app with exit code 3", () => {
  const f = fakeDeps(), g = createStartupGuard(f.deps);
  for (let i = 1; i <= RENDERER_MAX_RESTARTS; i++) {
    g.rendererGone({ reason: "crashed", exitCode: 139 });
    assert.deepEqual(f.calls.slice(-3).map((c) => c.split(":")[0]), ["lock", "reload", "notify"], "failure " + i);
    f.tick(1000);
  }
  assert.match(f.calls.find((c) => c.startsWith("notify")), /vault was locked/);
  g.rendererGone({ reason: "crashed", exitCode: 139 });                  // one more inside the window -> give up
  assert.deepEqual(f.calls.slice(-4).map((c) => c.split(":")[0]), ["lock", "lock", "errorBox", "exit"]);
  assert.equal(f.calls.at(-1), "exit:" + EXIT.RENDERER);
  assert.ok(events(f.logs).includes("renderer-restarts-exceeded"));
  g.rendererGone({ reason: "crashed" }); g.fatal(new Error("x"));        // after the end: nothing more happens
  assert.equal(f.calls.filter((c) => c.startsWith("exit")).length, 1);
});

test("D2: renderer failures spread out over time keep reloading; a clean exit is only logged", () => {
  const f = fakeDeps(), g = createStartupGuard(f.deps);
  for (let i = 0; i < 10; i++) { g.rendererGone({ reason: "oom" }); f.tick(RENDERER_WINDOW_MS + 1); }
  assert.equal(f.calls.filter((c) => c === "reload").length, 10);
  assert.ok(!f.calls.some((c) => c.startsWith("exit")));
  const c = fakeDeps(), gc = createStartupGuard(c.deps);
  gc.rendererGone({ reason: "clean-exit", exitCode: 0 });
  assert.deepEqual(c.calls, []);
  assert.deepEqual(events(c.logs), ["renderer-gone"]);
});

test("D2: only a failure to load the app's OWN page ends the app (exit code 4); blocked navigations are logged only", () => {
  const f = fakeDeps(), g = createStartupGuard(f.deps);
  g.failLoad(-20, "ERR_BLOCKED_BY_CLIENT", "https://example.com/", true);       // a refused navigation: expected
  g.failLoad(-6, "ERR_FILE_NOT_FOUND", "app://ui/index.html", false);           // a sub-frame: not the window
  g.failLoad(-3, "ERR_ABORTED", "app://ui/index.html", true);                    // replaced by another navigation
  assert.deepEqual(f.calls, []);
  assert.equal(f.logs.length, 3);
  assert.equal(f.logs[0][1].app, false);
  g.failLoad(-6, "ERR_FILE_NOT_FOUND", "app://ui/index.html", true);
  assert.deepEqual(f.calls.map((c) => c.split(":")[0]), ["lock", "errorBox", "exit"]);
  assert.equal(f.calls.at(-1), "exit:" + EXIT.LOAD);
  assert.ok(!JSON.stringify(f.logs).includes("example.com"), "URLs are never logged");
});

test("D2: an unexpected main-process error locks, logs only the error class, and exits with code 5", () => {
  const f = fakeDeps(), g = createStartupGuard(f.deps);
  const e = new TypeError("secret news text and password hunter2 inside a message");
  g.fatal(e);
  assert.deepEqual(f.calls.map((c) => c.split(":")[0]), ["lock", "errorBox", "exit"]);
  assert.equal(f.calls.at(-1), "exit:" + EXIT.FATAL);
  assert.deepEqual(f.logs[0], ["main-process-error", { type: "TypeError" }]);
  assert.ok(!JSON.stringify(f.logs).includes("hunter2") && !JSON.stringify(f.calls).includes("hunter2"));
  // a broken dialog or lock cannot stop the exit
  const b = fakeDeps(); b.deps.errorBox = () => { throw new Error("no dialog"); }; b.deps.lock = () => { throw new Error("x"); };
  createStartupGuard(b.deps).fatal("not an Error");
  assert.equal(b.calls.at(-1), "exit:" + EXIT.FATAL);
  assert.deepEqual(EXIT, { OK: 0, SWITCH: 2, RENDERER: 3, LOAD: 4, FATAL: 5 });
});

// ------------------------------------------------------------------------------------------------ the diagnostics log
test("diagnostics: fixed events, allow-listed fields, every value reduced to a safe token (no secrets, text, paths)", () => {
  assert.equal(formatLine("2026-12-18T06:00:00.000Z", "no-such-event", {}), null);
  const line = formatLine("2026-12-18T06:00:00.000Z", "renderer-gone", { reason: "crashed", exitCode: 139, count: 2,
    password: "hunter2", text: "TEST news", path: "C:\\Users\\x\\vault", url: "https://example.com" });
  assert.equal(line, "2026-12-18T06:00:00.000Z renderer-gone count=2 exitCode=139 reason=crashed\n");
  for (const nasty of ["C:\\Users\\Owner\\Desktop\\a b.vault", "../../etc/passwd", "<script>alert(1)</script>", "line\nbreak", "x".repeat(500), "\u202Eevil"]) {
    const t = token(nasty);
    assert.match(t, /^[A-Za-z0-9._:-]{1,40}$/, JSON.stringify(nasty));
    assert.ok(!/[\\/\s<>]/.test(t));
  }
  assert.equal(token(true), "yes"); assert.equal(token(NaN), "nan"); assert.equal(token(undefined), "-");
  assert.ok(EVENTS.includes("single-instance-lock-not-obtained") && EVENTS.includes("second-launch-received"));
  const lines = []; const d = createDiag({ write: (l) => lines.push(l), now: () => 0 });
  d.log("start", { version: "0.2.0", packaged: true }); d.log("bogus", { x: 1 });
  assert.deepEqual(lines, ["1970-01-01T00:00:00.000Z start packaged=yes version=0.2.0\n"]);
  createDiag({ write: () => { throw new Error("disk full"); } }).log("start", {});      // never throws
});

test("diagnostics file: in the data folder, capped in size, never breaks the app, ignored by the vault check", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-diag-"));
  F.setDataDir(path.join(dir, "ud"));
  const p = path.join(F.dataDir(), LOG_NAME);
  for (let i = 0; i < 3000; i++) F.appendDiagnostics("2026-12-18T06:00:00.000Z window-shown via=ready n=" + i + "\n");
  const size = fs.statSync(p).size;
  assert.ok(size <= MAX_LOG_BYTES && size >= MAX_LOG_BYTES / 4, String(size));
  const t = fs.readFileSync(p, "utf8");
  assert.ok(t.endsWith("n=2999\n") && /^2026-12-18T/.test(t), "keeps whole, newest lines");
  if (process.platform !== "win32") assert.equal(fs.statSync(p).mode & 0o777, 0o600);
  fs.rmSync(p); fs.mkdirSync(p);                                          // unwritable (a folder in the way): no exception
  F.appendDiagnostics("x\n");
  fs.rmdirSync(p);
  const h = createHandlers({ showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) });
  await h.handle("vault:create", { password: "diag throwaway pass 1", confirm: "diag throwaway pass 1" });
  F.appendDiagnostics("2026-12-18T06:00:00.000Z start\n");
  const r = await h.handle("vault:check", {});
  assert.deepEqual(r.data.files.map((f) => f.name), ["news-admin.vault"]);   // the log is not a vault file
});
