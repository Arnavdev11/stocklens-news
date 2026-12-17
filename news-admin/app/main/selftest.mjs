// DEVELOPMENT SELF-TEST (never loaded by a packaged build: main.mjs imports it only when !app.isPackaged and
// NEWS_ADMIN_SELFTEST=1). Used by the OS-level network test (scripts/test-network.sh), which runs the app under strace and in an
// isolated network namespace: it exercises the renderer's network paths and the real vault/signing code, prints one JSON line
// and quits.
import { Buffer } from "node:buffer";

export async function runSelfTest({ app, win, handlers, blocked, session, BrowserWindow }) {
  const out = { renderer: {}, main: {}, flow: {} };
  try {
    out.renderer = await win.webContents.executeJavaScript(`(async () => {
      const r = {};
      try { await fetch("https://example.com/"); r.fetch = "reached"; } catch (e) { r.fetch = "blocked"; }
      try { await fetch("http://93.184.215.14/"); r.fetch_ip = "reached"; } catch (e) { r.fetch_ip = "blocked"; }
      r.require = typeof require; r.process = typeof process; r.bridge = Object.keys(window.newsAdmin || {}).join(",");
      r.ws = await new Promise((res) => { try { const w = new WebSocket("wss://example.com/"); w.onopen = () => res("open"); w.onerror = () => res("blocked"); setTimeout(() => res("blocked"), 3000); } catch (e) { res("blocked"); } });
      r.img = await new Promise((res) => { const i = new Image(); i.onload = () => res("loaded"); i.onerror = () => res("blocked"); i.src = "https://example.com/x.png"; setTimeout(() => res("blocked"), 3000); });
      r.open = String(window.open("https://example.com/"));
      r.bad_channel = (await window.newsAdmin.call("shell:exec", {})).error;
      r.bad_payload = (await window.newsAdmin.call("vault:open", { password: "x", path: "/etc/passwd" })).error;
      return r;
    })()`);
    try { await fetch("https://example.com/"); out.main.fetch = "reached"; } catch (e) { out.main.fetch = "blocked"; }
    // below the CSP: requests made through the session itself must be cancelled by the session's request filter
    const before = blocked.length;
    try { await session.defaultSession.fetch("https://example.com/"); out.main.session_fetch = "reached"; } catch (e) { out.main.session_fetch = "blocked"; }
    try { await session.defaultSession.fetch("http://93.184.215.14/"); out.main.session_fetch_ip = "reached"; } catch (e) { out.main.session_fetch_ip = "blocked"; }
    const w2 = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    try { await w2.loadURL("https://example.com/"); out.main.window_load = "reached"; } catch (e) { out.main.window_load = "blocked"; } finally { w2.destroy(); }
    out.main.session_filter_cancelled = blocked.length - before;
    const pw = "self-test password 1234";
    const call = async (ch, p) => { const r = await handlers.handle(ch, p); if (!r.ok) throw new Error(ch + ": " + r.error); return r.data; };
    const st = await call("app:status", {});
    if (!st.vault_exists) await call("vault:create", { password: pw, confirm: pw }); else await call("vault:open", { password: pw });
    const date = st.today;
    const imp = await call("import:paste", { category: "order-wins", edition_date: date, text: "Self Test Ltd \u2013 Wins a synthetic order " + Date.now() + "." });
    await call("item:update", { id: imp.items[0].id, fields: { rights: "own-wording" } });
    await call("item:approve", { id: imp.items[0].id });
    const prev = await call("edition:preview", { edition_date: date });
    out.flow = { imported: imp.added, problems: prev.problems, next_sequence: prev.next_sequence > 0, key_id: /^k_/.test(prev.key_id || "") };
  } catch (e) {
    out.error = String(e && e.message || e).slice(0, 300);
  }
  out.blocked = blocked.length;
  process.stdout.write("SELFTEST " + Buffer.from(JSON.stringify(out)).toString("utf8") + "\n");
  setTimeout(() => app.quit(), 200);
}
