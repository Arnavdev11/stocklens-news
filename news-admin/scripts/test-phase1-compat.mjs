#!/usr/bin/env node
// Phase 1 compatibility, end to end and offline: an edition signed by News Admin (real vault, real IPC handlers) is sent to the
// REAL Phase 1 Worker (wrangler dev --local, Phase 1 code unchanged) publishing to Phase 1's fake Cloudflare Pages, and the public
// feed is then verified with Phase 1's own reader (tools/check-feed.mjs). Also: a correction and a withdrawal; a replay is refused.
// Uses only Phase 1's existing tools; nothing in Phase 1 is modified.   node news-admin/scripts/test-phase1-compat.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHandlers } from "../app/main/handlers.mjs";
import * as F from "../app/main/files.mjs";
import { makeDocx, SAMPLE_BLOCKS } from "../test/helpers.mjs";
import * as P1 from "../app/core/phase1.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 8788, API = 8797, SITE = 8798, PW = "compat test password 42";
const FAKE = { FAKE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", FAKE_PROJECT: "stocklens-news-feed-compat", FAKE_TOKEN: "compat-pages-token-not-a-secret-00" };
let failures = 0;
const check = (ok, what) => { console.log((ok ? "  ok   " : "  FAIL ") + what); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "na-compat-"));
F.setDataDir(path.join(tmp, "ud"));
const picks = { open: [], save: [] };
const h = createHandlers({ showOpenDialog: async () => ({ canceled: false, filePaths: [picks.open.shift()] }), showSaveDialog: async () => ({ canceled: false, filePath: picks.save.shift() }) });
const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(ch + ": " + r.error); return r.data; };

const procs = [];
try {
  const st = await call("vault:create", { password: PW, confirm: PW });
  const today = st.today, title = (() => { const [y, m, d] = today.split("-").map(Number); return d + " " + ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1] + " " + y; })();
  const docx = path.join(tmp, "today.docx");
  fs.writeFileSync(docx, makeDocx(SAMPLE_BLOCKS.map((b, i) => (i === 0 ? ["p", "Corporate Announcements \u2013 " + title] : b))));
  picks.open.push(docx);
  const imp = await call("import:docx", { edition_date: null });
  for (const it of imp.items) { await call("item:update", { id: it.id, fields: { rights: "own-wording" } }); await call("item:approve", { id: it.id }); }
  const ed1 = path.join(tmp, "ed1.json"); picks.save.push(ed1);
  await call("edition:sign", { edition_date: today, confirm: true });
  const trustedFile = path.join(tmp, "trusted-keys.json"); fs.writeFileSync(trustedFile, (await call("app:status")).trusted_keys);

  // Phase 1 Worker (unchanged) + Phase 1 fake Cloudflare
  procs.push(spawn("node", [path.join(REPO, "tools/fake-cloudflare-server.mjs")], { env: { ...process.env, FAKE_API_PORT: String(API), FAKE_SITE_PORT: String(SITE), ...FAKE }, stdio: "ignore" }));
  fs.writeFileSync(path.join(tmp, "dev.vars"), "PUBLISHING_ENABLED=true\nTRUSTED_KEYS=" + fs.readFileSync(trustedFile, "utf8") + "\nCF_API_BASE=http://127.0.0.1:" + API +
    "\nFEED_URL=http://127.0.0.1:" + SITE + "\nCF_ACCOUNT_ID=" + FAKE.FAKE_ACCOUNT_ID + "\nPAGES_PROJECT=" + FAKE.FAKE_PROJECT + "\nCF_PAGES_TOKEN=" + FAKE.FAKE_TOKEN + "\n");
  procs.push(spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--env-file", path.join(tmp, "dev.vars"), "--persist-to", path.join(tmp, "state")],
    { cwd: path.join(REPO, "worker"), env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" }, stdio: "ignore", detached: true }));
  for (let i = 0; i < 120; i++) { try { if ((await fetch("http://127.0.0.1:" + PORT + "/v1/status")).ok) break; } catch (e) { /* starting */ } await sleep(500); }
  const send = async (file) => { const body = fs.readFileSync(file, "utf8"); const r = await fetch("http://127.0.0.1:" + PORT + "/v1/editions", { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) } }); return { status: r.status, body: await r.json() }; };
  const feed = () => JSON.parse(execFileSync("node", [path.join(REPO, "tools/check-feed.mjs"), "http://127.0.0.1:" + SITE, trustedFile], { encoding: "utf8" }).trim().split("\n").pop());

  console.log("Phase 1 Worker accepts News Admin editions:");
  const r1 = await send(ed1);
  check(r1.status === 202 && r1.body.published === true, "signed edition accepted and published (HTTP " + r1.status + ")");
  let f = feed();
  check(f.ok && f.editions === 1 && f.dates[0] === today, "public feed verifies with Phase 1's reader: 1 edition for " + today);
  const live = await (await fetch("http://127.0.0.1:" + SITE + "/v1/feed.json")).json();
  const edText = await (await fetch("http://127.0.0.1:" + SITE + "/" + live.editions[0].path)).text();
  check(edText === fs.readFileSync(ed1, "utf8"), "the published edition file is byte-identical to the file News Admin saved");
  check(JSON.parse(edText).payload.items.length === 7, "all 7 items published, held-back items absent");
  check((await send(ed1)).body.status === "already_accepted", "re-sending the same file is safe");

  const items = await call("items:list", { edition_date: today, status: "approved" });
  await call("item:unapprove", { id: items[0].id }); await call("item:reject", { id: items[0].id });
  const ed2 = path.join(tmp, "ed2.json"); picks.save.push(ed2);
  await call("edition:sign", { edition_date: today, confirm: true });
  const r2 = await send(ed2);
  check(r2.status === 202 && r2.body.replaced === true, "correction accepted and replaces the date");
  f = feed(); check(f.ok && f.editions === 1, "feed still verifies after the correction");
  check((await send(ed1)).body.superseded === true, "the superseded first edition cannot come back");
  const wd = path.join(tmp, "wd.json"); picks.save.push(wd);
  await call("edition:withdraw", { edition_date: today, confirm_text: "WITHDRAW" });
  check((await send(wd)).status === 202, "withdrawal accepted");
  f = feed(); check(f.ok && f.editions === 0, "the date is gone from the public feed");
} catch (e) {
  check(false, "unexpected error: " + e.message);
} finally {
  for (const p of procs) { try { process.kill(-p.pid); } catch (e) { try { p.kill(); } catch (e2) { /* gone */ } } }
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log("\nPHASE 1 COMPATIBILITY:", failures ? failures + " FAILURE(S)" : "PASS");
process.exit(failures ? 1 : 0);
