// What the main process does when its window does not appear, a second copy is started, the window's renderer process dies,
// the app's own page fails to load, or the main process hits an unexpected error. Independent of Electron (the window,
// dialogs and exit are passed in as `deps`), so every path is unit-tested in plain Node.
//
// Exit codes (also returned by the portable .exe, which waits for the app):
//   0  normal quit, or a second launch that handed over to the running window
//   2  refused a debugging / security-weakening command-line switch (main.mjs)
//   3  the window's renderer kept failing (more than RENDERER_MAX_RESTARTS within RENDERER_WINDOW_MS)
//   4  the app's own page could not be loaded
//   5  unexpected main-process error
export const EXIT = Object.freeze({ OK: 0, SWITCH: 2, RENDERER: 3, LOAD: 4, FATAL: 5 });
export const SHOW_TIMEOUT_MS = 10000;                 // show the window anyway if it has not signalled ready-to-show by then
export const RENDERER_MAX_RESTARTS = 3;
export const RENDERER_WINDOW_MS = 60000;
const APP_NAME = "StockLens News Admin";

/* deps: log(event, details), show(), focus(), reload(), lock(), notify(message) [non-blocking],
         errorBox(title, message) [blocking], exit(code), now(), isAppUrl(url) */
export function createStartupGuard(deps) {
  let shown = false, ended = false;
  const gone = [];
  function showOnce(via) {
    if (shown) return false;
    shown = true;
    deps.log("window-shown", { via });
    deps.show();
    return true;
  }
  function end(code, title, message) {
    if (ended) return;
    ended = true;
    try { deps.lock(); } catch (e) { /* keys are dropped by the exit anyway */ }
    deps.log("exit", { code });
    try { deps.errorBox(title, message); } catch (e) { /* no dialog available: still exit */ }
    deps.exit(code);
  }
  return {
    get shown() { return shown; },
    readyToShow() { showOnce("ready"); },
    timeout() { showOnce("timeout"); },
    /* a second launch was refused by the single-instance lock: bring THIS window forward (even if it never became ready) */
    secondInstance() {
      deps.log("second-launch-received");
      showOnce("second-launch");
      try { deps.show(); deps.focus(); } catch (e) { /* window already gone */ }
    },
    /* the window's renderer process died: drop the keys (the page cannot be trusted), reload a few times, then give up */
    rendererGone(details = {}) {
      const reason = details.reason, exitCode = details.exitCode;
      if (reason === "clean-exit" || ended) { deps.log("renderer-gone", { reason, exitCode }); return; }
      const t = deps.now();
      while (gone.length && t - gone[0] > RENDERER_WINDOW_MS) gone.shift();
      gone.push(t);
      deps.log("renderer-gone", { reason, exitCode, count: gone.length });
      deps.lock();
      if (gone.length > RENDERER_MAX_RESTARTS) {
        deps.log("renderer-restarts-exceeded", { count: gone.length });
        end(EXIT.RENDERER, APP_NAME, "The window kept stopping unexpectedly (" + String(reason).slice(0, 40) + "), so " + APP_NAME + " has closed.\n\nThe vault was locked. The file news-admin-startup.log in the app's data folder lists what happened.");
        return;
      }
      deps.reload();
      deps.notify("The window stopped unexpectedly and has been reloaded. For safety the vault was locked: open it again with your password.");
    },
    /* a page failed to load. Blocked navigations (anything that is not the app's own page) are expected: logged only. */
    failLoad(code, description, url, isMainFrame) {
      const app = !!deps.isAppUrl(url);
      deps.log("window-load-failed", { code, description, app });
      if (!isMainFrame || !app || code === -3) return;               // -3 = ERR_ABORTED (a navigation replaced by another)
      end(EXIT.LOAD, APP_NAME, APP_NAME + " could not load its window (" + String(description).slice(0, 40) + ").\n\nNothing was changed. The file news-admin-startup.log in the app's data folder lists what happened.");
    },
    unresponsive() { deps.log("window-unresponsive"); },
    responsive() { deps.log("window-responsive"); },
    childGone(details = {}) { deps.log("child-process-gone", { type: details.type, reason: details.reason, exitCode: details.exitCode }); },
    /* unexpected main-process error: log the error's class name only (a message could contain anything), then exit */
    fatal(err) {
      deps.log("main-process-error", { type: err && err.name ? err.name : typeof err });
      end(EXIT.FATAL, APP_NAME, APP_NAME + " hit an unexpected error and has closed.\n\nThe vault was locked. The file news-admin-startup.log in the app's data folder lists what happened.");
    },
  };
}
