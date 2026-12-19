// REGRESSION (audit D4, D5).
// D4: a ZIP part whose CRC-32 does not match the checksum in the ZIP directory is refused (stored and deflated parts).
// D5: temporary files are cleaned up safely: a failed save leaves no temp file behind, and a temp file never overwrites or
//     deletes a file it did not create itself. Fictional data and throwaway passwords only.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { readZip, readText, writeZip, crc32, ZipError } from "../app/core/zip.mjs";
import { importDocx } from "../app/core/docx.mjs";
import { importSheet } from "../app/core/sheet.mjs";
import * as F from "../app/main/files.mjs";
import { createHandlers } from "../app/main/handlers.mjs";
import { makeDocx, makeXlsx, SAMPLE_BLOCKS } from "./helpers.mjs";

/* a one-part ZIP stored WITHOUT compression, so its content bytes can be altered in place */
function storedZip(name, data, crcOverride) {
  const n = Buffer.from(name), d = Buffer.from(data), crc = crcOverride === undefined ? crc32(new Uint8Array(d)) : crcOverride;
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
  const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + d.length, 16);
  return new Uint8Array(Buffer.concat([lh, n, d, ch, n, end]));
}

// ------------------------------------------------------------------------------------------------ D4
test("D4: CRC-32 implementation matches the standard and zlib", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);           // the CRC-32 check value
  assert.equal(crc32(new Uint8Array(0)), 0);
  const big = crypto.randomBytes(200000);
  assert.equal(crc32(new Uint8Array(big)), zlib.crc32(big) >>> 0);
});

test("D4: a stored part altered in place (same size) is refused; the unaltered part is read", () => {
  const good = storedZip("word/document.xml", "<w:document>TEST fictional</w:document>");
  assert.equal(readText(readZip(good), "word/document.xml"), "<w:document>TEST fictional</w:document>");
  const bad = good.slice(); bad[30 + "word/document.xml".length + 15] ^= 0x01;      // flip one bit of the content
  assert.throws(() => readZip(bad).get("word/document.xml").read(), (e) => e instanceof ZipError && /checksum mismatch in word\/document\.xml/.test(e.message));
  const wrongCrc = storedZip("a.xml", "abc", 0x12345678);
  assert.throws(() => readText(readZip(wrongCrc), "a.xml"), /checksum mismatch/);
});

test("D4: a deflated part whose recorded checksum is wrong is refused; DOCX and XLSX imports report it as damaged", () => {
  const corruptCrc = (zipBytes, partName) => {                  // change the CRC in the central directory entry of one part
    const b = Buffer.from(zipBytes);
    for (let i = b.length - 22; i >= 0; i--) if (b.readUInt32LE(i) === 0x02014b50 && b.toString("utf8", i + 46, i + 46 + b.readUInt16LE(i + 28)) === partName) { b.writeUInt32LE((b.readUInt32LE(i + 16) ^ 1) >>> 0, i + 16); return new Uint8Array(b); }
    throw new Error("part not found");
  };
  // refused = a fatal import result, or a ZipError (shown to the owner as is by the IPC layer); never items
  const refused = (fn) => { try { const r = fn(); assert.equal(r.fatal, true); return r.problems.join(" "); } catch (e) { assert.ok(e instanceof ZipError, String(e)); return e.message; } };
  const docx = makeDocx(SAMPLE_BLOCKS);
  assert.ok(importDocx(docx).items.length > 0);
  assert.match(refused(() => importDocx(corruptCrc(docx, "word/document.xml"))), /checksum mismatch/);
  const xlsx = makeXlsx([["Headline", "Category"], ["TEST Crc Fictional Ltd \u2013 Wins order (fictional).", "Order Wins"]]);
  assert.equal(importSheet(xlsx, "xlsx", "order-wins").items.length, 1);
  assert.match(refused(() => importSheet(corruptCrc(xlsx, "xl/worksheets/sheet1.xml"), "xlsx", "order-wins")), /checksum mismatch/);
  // the writer used by the tests records correct checksums (so every other test exercises the check too)
  const z = readZip(writeZip([{ name: "x.txt", data: "hello" }]));
  assert.equal(readText(z, "x.txt"), "hello");
});

test("D4 through IPC: importing a DOCX with a bad checksum shows the reason and adds nothing", async () => {
  const dir = freshDataDir(), PW = "crc throwaway password 1";
  const bad = Buffer.from(makeDocx(SAMPLE_BLOCKS));
  for (let i = bad.length - 22; i >= 0; i--) if (bad.readUInt32LE(i) === 0x02014b50 && bad.toString("utf8", i + 46, i + 46 + bad.readUInt16LE(i + 28)) === "word/document.xml") { bad.writeUInt32LE((bad.readUInt32LE(i + 16) ^ 1) >>> 0, i + 16); break; }
  const file = path.join(dir, "altered.docx"); fs.writeFileSync(file, bad);
  const h = createHandlers({ showOpenDialog: async () => ({ canceled: false, filePaths: [file] }), showSaveDialog: async () => ({ canceled: true }) });
  await h.handle("vault:create", { password: PW, confirm: PW });
  const r = await h.handle("import:docx", { edition_date: "2026-12-18" });
  assert.equal(r.ok, false);
  assert.match(r.error, /checksum mismatch in word\/document\.xml/);
  assert.deepEqual((await h.handle("items:list", { edition_date: null, status: null })).data, []);
});

// ------------------------------------------------------------------------------------------------ D5
function freshDataDir() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-tmp-")); F.setDataDir(path.join(dir, "ud")); return dir; }
const listTmp = (d) => fs.readdirSync(d).filter((n) => n.includes(".tmp"));

test("D5: a Save that fails at the rename or during the write leaves no temp file and does not touch the chosen file", () => {
  const dir = freshDataDir(), target = path.join(dir, "trusted-keys.json");
  fs.writeFileSync(target, "EXISTING - must survive");
  const orig = { renameSync: fs.renameSync, writeFileSync: fs.writeFileSync };
  fs.renameSync = () => { const e = new Error("injected"); e.code = "EIO"; throw e; };
  try { assert.throws(() => F.writePicked(target, "NEW"), /injected/); } finally { fs.renameSync = orig.renameSync; }
  assert.deepEqual(listTmp(dir), []);
  assert.equal(fs.readFileSync(target, "utf8"), "EXISTING - must survive");
  fs.writeFileSync = (p, data, opts) => { if (String(p).includes(".tmp-")) { orig.writeFileSync(p, "partial", opts); const e = new Error("disk full"); e.code = "ENOSPC"; throw e; } return orig.writeFileSync(p, data, opts); };
  try { assert.throws(() => F.writePicked(target, "NEW"), /disk full/); } finally { fs.writeFileSync = orig.writeFileSync; }
  assert.deepEqual(listTmp(dir), []);                                    // the partial temp file it created was removed
  assert.equal(fs.readFileSync(target, "utf8"), "EXISTING - must survive");
  F.writePicked(target, "NEW");                                          // and a normal save works
  assert.equal(fs.readFileSync(target, "utf8"), "NEW");
  assert.deepEqual(listTmp(dir), []);
});

test("D5: a Save never overwrites or deletes an existing file that happens to have the temp file's name", () => {
  const dir = freshDataDir(), target = path.join(dir, "edition.json");
  const orig = crypto.randomBytes;
  crypto.randomBytes = (n) => Buffer.alloc(n, 0xab);                     // force a known temp name ...
  const clash = target + ".tmp-" + "ab".repeat(6);
  fs.writeFileSync(clash, "SOMEONE ELSE'S FILE");                        // ... that is already taken
  try { assert.throws(() => F.writePicked(target, "NEW"), (e) => e.code === "EEXIST"); } finally { crypto.randomBytes = orig; }
  assert.equal(fs.readFileSync(clash, "utf8"), "SOMEONE ELSE'S FILE");   // untouched
  assert.equal(fs.existsSync(target), false);
});

test("D5: a vault save that fails after writing its temp file leaves no news-admin.vault.tmp; a stale one is replaced", () => {
  freshDataDir();
  F.writeVault("VAULT v1");
  for (const fn of ["copyFileSync", "renameSync"]) {
    F.writeVault("VAULT v1");
    const orig = fs[fn];
    fs[fn] = (...a) => { if (String(a[0]).endsWith("news-admin.vault") || String(a[0]).endsWith(".vault.tmp")) { const e = new Error("injected " + fn); e.code = "EIO"; throw e; } return orig(...a); };
    try { assert.throws(() => F.writeVault("VAULT v2"), /injected/); } finally { fs[fn] = orig; }
    assert.deepEqual(listTmp(F.dataDir()), [], fn);
    assert.equal(fs.readFileSync(path.join(F.dataDir(), "news-admin.vault"), "utf8"), "VAULT v1", fn);
  }
  fs.writeFileSync(path.join(F.dataDir(), "news-admin.vault.tmp"), "STALE FROM A CRASH");   // the app's own scratch file
  F.writeVault("VAULT v3");
  assert.equal(fs.readFileSync(path.join(F.dataDir(), "news-admin.vault"), "utf8"), "VAULT v3");
  assert.deepEqual(listTmp(F.dataDir()), []);
  fs.mkdirSync(path.join(F.dataDir(), "news-admin.vault.tmp"));         // not a plain file: left alone, save refused
  assert.throws(() => F.writeVault("VAULT v4"));
  assert.equal(fs.readFileSync(path.join(F.dataDir(), "news-admin.vault"), "utf8"), "VAULT v3");
  assert.ok(fs.statSync(path.join(F.dataDir(), "news-admin.vault.tmp")).isDirectory());
});

test("D5 through IPC: a failed password-change write and a failed backup leave no temp file; the vault still opens", async () => {
  const dir = freshDataDir(), PW = "temp throwaway password 1", NEW = "temp throwaway password 2";
  const picks = [];
  const h = createHandlers({ showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: false, filePath: picks.shift() }) });
  const call = async (c, p = {}) => { const r = await h.handle(c, p); if (!r.ok) throw new Error(r.error); return r.data; };
  await call("vault:create", { password: PW, confirm: PW });
  const before = fs.readFileSync(path.join(F.dataDir(), "news-admin.vault"), "utf8");
  const orig = fs.renameSync;
  fs.renameSync = () => { const e = new Error("injected"); e.code = "EIO"; throw e; };
  try {
    assert.equal((await h.handle("vault:change-password", { current: PW, next: NEW, confirm: NEW })).ok, false);
    picks.push(path.join(dir, "backup.vault"));
    assert.equal((await h.handle("vault:backup", {})).ok, false);
  } finally { fs.renameSync = orig; }
  assert.deepEqual(listTmp(F.dataDir()), []);                            // no news-admin.vault.tmp under the NEW password
  assert.deepEqual(listTmp(dir), []);
  assert.equal(fs.readFileSync(path.join(F.dataDir(), "news-admin.vault"), "utf8"), before);
  await call("vault:lock");
  assert.equal((await h.handle("vault:open", { password: NEW })).ok, false);
  await call("vault:open", { password: PW });
});
