// Startup and window diagnostics (main process). LOCAL ONLY: a small text file in the app's own data folder,
// <userData>/vault/news-admin-startup.log, so that a launch which shows no window can be diagnosed without a debugger.
// Nothing is ever sent anywhere.
//
// Privacy by construction: a line holds a timestamp, one event name from the fixed list below, and only allow-listed detail
// fields, each reduced to a short safe token (letters, digits, . _ : -). Passwords, keys, news text, file names and paths can
// never appear: no caller-supplied free text is written, and every value is filtered character by character.
export const LOG_NAME = "news-admin-startup.log";
export const MAX_LOG_BYTES = 64 * 1024;

export const EVENTS = Object.freeze([
  "start",                              // version, electron, chrome, node, platform, arch, packaged
  "single-instance-lock-not-obtained",  // this launch exits (code 0): another instance runs, or the lock could not be taken
  "second-launch-received",             // this instance was asked by a second launch to come forward
  "ready",                              // Electron is ready
  "window-created",
  "window-shown",                       // via: ready | timeout | second-launch
  "window-load-failed",                 // code, description (Chromium error name), app (whether it was the app's own page)
  "renderer-gone",                      // reason, exitCode, count
  "renderer-restarts-exceeded",         // count; the app exits (code 3)
  "window-unresponsive", "window-responsive",
  "child-process-gone",                 // type, reason, exitCode
  "main-process-error",                 // type (error class name only); the app exits (code 5)
  "exit",                               // code
  "quit",
]);
const DETAIL_KEYS = new Set(["version", "electron", "chrome", "node", "platform", "arch", "packaged", "via", "code", "description", "app",
  "reason", "exitCode", "count", "type", "seconds"]);

/* any value -> a short safe token (never throws) */
export function token(v) {
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.trunc(v)).slice(0, 12) : "nan";
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (v === null || v === undefined) return "-";
  return String(v).replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 40) || "-";
}

/* -> one log line, or null for an unknown event (unknown detail keys are dropped) */
export function formatLine(iso, event, details = {}) {
  if (!EVENTS.includes(event)) return null;
  let line = token(iso) + " " + event;
  if (details && typeof details === "object") {
    for (const k of Object.keys(details).sort()) if (DETAIL_KEYS.has(k)) line += " " + k + "=" + token(details[k]);
  }
  return line + "\n";
}

/* -> { log(event, details) } that never throws; `write(line)` does the file work */
export function createDiag({ write, now = () => Date.now() }) {
  return {
    log(event, details) {
      try { const line = formatLine(new Date(now()).toISOString(), event, details); if (line) write(line); }
      catch (e) { /* diagnostics must never break the app */ }
    },
  };
}
