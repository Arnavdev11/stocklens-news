// REGRESSION: "before-restore" copies must never overwrite an existing file.
// Before the fix, two restores within the same clock second produced the same name, news-admin.vault.before-restore-<stamp>,
// and the second copy silently replaced the first. Now each copy is created exclusively (COPYFILE_EXCL) and a taken name gets
// the next suffix (-2 ... -999). Fictional vaults and throwaway passwords only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHandlers } from "../app/main/handlers.mjs";
import * as F from "../app/main/files.mjs";

const PW = "before-restore throwaway pw 1";
const FROZEN = Date.UTC(2026, 11, 18, 6, 0, 0);          // every restore below happens in the same clock second
const STAMP = "20261218-113000";                          // that second in IST, as the app writes it
const BASE = "news-admin.vault.before-restore-" + STAMP;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-br-"));
  F.setDataDir(path.join(dir, "userData"));
  const picks = { open: [], save: [] };
  const h = createHandlers({
    clock: () => FROZEN,
    showOpenDialog: async () => { const p = picks.open.shift(); return p ? { canceled: false, filePaths: [p] } : { canceled: true, filePaths: [] }; },
    showSaveDialog: async () => { const p = picks.save.shift(); return p ? { canceled: false, filePath: p } : { canceled: true }; },
  });
  const call = async (ch, p = {}) => { const r = await h.handle(ch, p); if (!r.ok) throw new Error(r.error); return r.data; };
  const fail = async (ch, p = {}) => { const r = await h.handle(ch, p); assert.equal(r.ok, false, ch + " should fail"); return r.error; };
  const vf = (n = "news-admin.vault") => path.join(F.dataDir(), n);
  const read = (p) => fs.readFileSync(p, "utf8");
  return { dir, call, fail, picks, vf, read };
}
async function vaultWithBackup(s) {
  await s.call("vault:create", { password: PW, confirm: PW });
  const bk = path.join(s.dir, "backup.vault");
  s.picks.save.push(bk); await s.call("vault:backup");
  return bk;
}
async function restore(s, bk) { s.picks.open.push(bk); return s.call("vault:restore", { password: PW }); }
async function edit(s, text) { await s.call("item:add", { category: "order-wins", edition_date: "2026-12-18", text }); }

test("two and three restores in the same second keep every before-restore copy (no overwrite)", async () => {
  const s = setup(); const bk = await vaultWithBackup(s);
  await edit(s, "TEST First Fictional Ltd \u2013 Order (fictional).");
  const v1 = s.read(s.vf());
  const r1 = await restore(s, bk);
  await edit(s, "TEST Second Fictional Ltd \u2013 Order (fictional).");
  const v2 = s.read(s.vf());
  const r2 = await restore(s, bk);
  await edit(s, "TEST Third Fictional Ltd \u2013 Order (fictional).");
  const v3 = s.read(s.vf());
  const r3 = await restore(s, bk);
  assert.deepEqual([r1.previous_kept_as, r2.previous_kept_as, r3.previous_kept_as], [BASE, BASE + "-2", BASE + "-3"]);
  assert.equal(s.read(s.vf(BASE)), v1);                                  // each copy = the vault just before ITS restore
  assert.equal(s.read(s.vf(BASE + "-2")), v2);
  assert.equal(s.read(s.vf(BASE + "-3")), v3);
  assert.equal(new Set([v1, v2, v3]).size, 3);
  const names = (await s.call("vault:check")).files.map((f) => f.name);   // the read-only check lists all of them
  for (const n of [BASE, BASE + "-2", BASE + "-3"]) assert.ok(names.includes(n), n);
  for (const f of (await s.call("vault:check")).files) assert.equal(f.ok, true, f.name);
});

test("an existing file with the would-be name is never touched; the new copy takes the next free suffix", async () => {
  const s = setup(); const bk = await vaultWithBackup(s);
  fs.writeFileSync(s.vf(BASE), "SENTINEL A - must survive");
  fs.writeFileSync(s.vf(BASE + "-2"), "SENTINEL B - must survive");
  const before = s.read(s.vf());
  const r = await restore(s, bk);
  assert.equal(r.previous_kept_as, BASE + "-3");
  assert.equal(s.read(s.vf(BASE)), "SENTINEL A - must survive");
  assert.equal(s.read(s.vf(BASE + "-2")), "SENTINEL B - must survive");
  assert.equal(s.read(s.vf(BASE + "-3")), before);
});

test("when all 999 names for the second are taken the restore is refused and nothing changes", async () => {
  const s = setup(); const bk = await vaultWithBackup(s);
  for (let n = 1; n <= F.MAX_SAME_STAMP; n++) fs.writeFileSync(s.vf(BASE + (n === 1 ? "" : "-" + n)), "taken " + n);
  const before = s.read(s.vf()), count = fs.readdirSync(F.dataDir()).length;
  s.picks.open.push(bk);
  assert.match(await s.fail("vault:restore", { password: PW }), /too many before-restore copies/);
  assert.equal(s.read(s.vf()), before);                                  // the vault was not replaced
  assert.equal(fs.readdirSync(F.dataDir()).length, count);              // no file added
  for (const n of [1, 2, 500, 999]) assert.equal(s.read(s.vf(BASE + (n === 1 ? "" : "-" + n))), "taken " + n);
});

test("a copy that fails midway removes only its own partial file; the vault and other copies are unchanged", async () => {
  const s = setup(); const bk = await vaultWithBackup(s);
  fs.writeFileSync(s.vf(BASE), "SENTINEL - must survive");
  const before = s.read(s.vf());
  const orig = fs.copyFileSync;
  fs.copyFileSync = (src, dest, mode) => {
    if (String(dest).includes("before-restore") && !fs.existsSync(dest)) { fs.writeFileSync(dest, "partial"); const e = new Error("injected disk failure"); e.code = "EIO"; throw e; }
    return orig(src, dest, mode);
  };
  try { s.picks.open.push(bk); assert.ok(await s.fail("vault:restore", { password: PW })); }
  finally { fs.copyFileSync = orig; }
  assert.equal(s.read(s.vf()), before);
  assert.equal(s.read(s.vf(BASE)), "SENTINEL - must survive");
  assert.equal(fs.existsSync(s.vf(BASE + "-2")), false);                // the partial copy was removed
  const r = await restore(s, bk);                                        // and the next restore works
  assert.equal(r.previous_kept_as, BASE + "-2");
});

test("allowed before-restore names are exact; anything else is never read, listed or written", () => {
  for (const ok of [BASE, BASE + "-2", BASE + "-9", BASE + "-10", BASE + "-999"]) assert.ok(F.BEFORE_RESTORE_RE.test(ok), ok);
  for (const bad of [BASE + "-1", BASE + "-0", BASE + "-01", BASE + "-1000", BASE + "-x", BASE + "-2/../x", BASE + ".vault",
    "news-admin.vault.before-restore-2026121-113000", "news-admin.vault.before-restore-20261218-11300", "../" + BASE]) assert.ok(!F.BEFORE_RESTORE_RE.test(bad), bad);
  const s = setup();
  fs.writeFileSync(s.vf(BASE + "-1000"), "x"); fs.writeFileSync(s.vf(BASE + "-01"), "x");
  assert.deepEqual(F.listVaultFiles().map((f) => f.name), []);           // not listed
  assert.throws(() => F.keepBeforeRestore("../../etc"), /bad before-restore stamp/);
  assert.throws(() => F.keepBeforeRestore("20261218-113000-2"), /bad before-restore stamp/);
});
