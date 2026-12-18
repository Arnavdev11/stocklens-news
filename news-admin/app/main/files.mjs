// All filesystem access of the app. Only two kinds of location are ever touched:
//   1. the app's own data folder (<userData>/vault), through fixed file names only;
//   2. files the owner picked in a native Open/Save dialog during the same request.
// The renderer can never send a path: no IPC request carries one, and dialogs are opened by the main process.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { LOG_NAME, MAX_LOG_BYTES } from "./diag.mjs";

export const NAMES = Object.freeze({ VAULT: "news-admin.vault", PREV: "news-admin.vault.prev", TMP: "news-admin.vault.tmp", LOG: LOG_NAME });
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_VAULT_BYTES = 50 * 1024 * 1024;
/* before-restore copies: news-admin.vault.before-restore-YYYYMMDD-HHMMSS, then -2 ... -999 when that name is already taken */
export const BEFORE_RESTORE_RE = /^news-admin\.vault\.before-restore-\d{8}-\d{6}(?:-(?:[2-9]|[1-9]\d{1,2}))?$/;
export const MAX_SAME_STAMP = 999;

export class FileError extends Error {}

let DATA_DIR = null;
export function setDataDir(userData) {
  DATA_DIR = path.join(userData, "vault");
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  return DATA_DIR;
}
export function dataDir() { if (!DATA_DIR) throw new FileError("internal: data folder not set"); return DATA_DIR; }
function dataPath(name) {
  if (!Object.values(NAMES).includes(name) && !BEFORE_RESTORE_RE.test(name)) throw new FileError("internal: not an allowed data file");
  return path.join(dataDir(), name);
}

/* READ-ONLY listing of the data folder's vault files (current, previous save, before-restore copies) */
export function listVaultFiles() {
  const out = [];
  for (const name of fs.readdirSync(dataDir()).sort()) {
    if (!(name === NAMES.VAULT || name === NAMES.PREV || BEFORE_RESTORE_RE.test(name))) continue;
    const st = fs.statSync(dataPath(name));
    if (!st.isFile()) continue;
    out.push({ name, bytes: st.size, modified: st.mtime.toISOString(), read: () => (st.size > MAX_VAULT_BYTES ? null : fs.readFileSync(dataPath(name), "utf8")) });
  }
  return out;
}

export function vaultExists() { return fs.existsSync(dataPath(NAMES.VAULT)); }
export function readVault() {
  const p = dataPath(NAMES.VAULT), st = fs.statSync(p);
  if (st.size > MAX_VAULT_BYTES) throw new FileError("the vault file is too large");
  return fs.readFileSync(p, "utf8");
}
/* atomic replace: write temp, flush, keep the previous file as .prev, rename.
   The temp file is the app's own fixed-name scratch file: a stale one (left by a crash) is removed first, a fresh one is created
   exclusively, and on ANY failure it is removed again, so a failed save leaves no copy of the new contents behind. */
export function writeVault(text) {
  const tmp = dataPath(NAMES.TMP), cur = dataPath(NAMES.VAULT), prev = dataPath(NAMES.PREV);
  removeOwnTemp(tmp);
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    try { fs.writeFileSync(fd, text, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (fs.existsSync(cur)) fs.copyFileSync(cur, prev);
    fs.renameSync(tmp, cur);
  } catch (e) { removeOwnTemp(tmp); throw e; }
}
function removeOwnTemp(p) { try { if (fs.lstatSync(p).isFile()) fs.unlinkSync(p); } catch (e) { /* absent, or not a plain file: left alone */ } }

/* startup diagnostics (see diag.mjs): append one line; past MAX_LOG_BYTES keep only the newest half. Never throws. */
export function appendDiagnostics(line) {
  try {
    const p = dataPath(NAMES.LOG);
    fs.appendFileSync(p, line, { encoding: "utf8", mode: 0o600 });
    if (fs.statSync(p).size > MAX_LOG_BYTES) {
      const t = fs.readFileSync(p, "utf8"), keep = t.slice(t.length - Math.floor(MAX_LOG_BYTES / 2));
      fs.writeFileSync(p, keep.slice(keep.indexOf("\n") + 1), { encoding: "utf8", mode: 0o600 });
    }
  } catch (e) { /* diagnostics must never break the app */ }
}
/* Copy the current vault to a NEW before-restore file. Never overwrites: each attempt uses exclusive creation (COPYFILE_EXCL),
   so the operating system refuses to replace any existing file, even one created a moment earlier. A taken name gets the next
   suffix (-2, -3, ... -999). A failed copy removes only the partial file it created itself. -> the name used */
export function keepBeforeRestore(stamp) {
  if (typeof stamp !== "string" || !/^\d{8}-\d{6}$/.test(stamp)) throw new FileError("internal: bad before-restore stamp");
  const cur = dataPath(NAMES.VAULT);
  if (!fs.existsSync(cur)) return null;
  for (let n = 1; n <= MAX_SAME_STAMP; n++) {
    const name = "news-admin.vault.before-restore-" + stamp + (n === 1 ? "" : "-" + n), dest = dataPath(name);
    if (fs.existsSync(dest)) continue;                              // taken: never touched (guard 1)
    try { fs.copyFileSync(cur, dest, fs.constants.COPYFILE_EXCL); return name; }   // guard 2: the OS refuses to replace a file
    catch (e) {
      if (e && e.code === "EEXIST") continue;                       // appeared in between: left untouched
      try { fs.unlinkSync(dest); } catch (e2) { /* nothing was created */ }   // did not exist before this attempt: our own partial file
      throw e;
    }
  }
  throw new FileError("too many before-restore copies for this second; nothing was changed");
}

/* a file the owner just picked in an Open dialog */
export function readPicked(p, max = MAX_IMPORT_BYTES) {
  if (typeof p !== "string" || !path.isAbsolute(p)) throw new FileError("no file chosen");
  const st = fs.statSync(p);
  if (!st.isFile()) throw new FileError("that is not a file");
  if (st.size > max) throw new FileError("the file is larger than " + Math.round(max / 1048576) + " MB");
  return new Uint8Array(fs.readFileSync(p));
}
/* a path the owner just picked in a Save dialog (the dialog itself asks before replacing an existing file).
   Written through a temp file beside it that is created EXCLUSIVELY under a random name (so no existing file can be touched)
   and removed again on any failure; the chosen file is replaced only by the final rename. */
export function writePicked(p, text) {
  if (typeof p !== "string" || !path.isAbsolute(p)) throw new FileError("no file chosen");
  const tmp = p + ".tmp-" + crypto.randomBytes(6).toString("hex");
  try { fs.writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600, flag: "wx" }); }
  catch (e) { if (!e || e.code !== "EEXIST") removeOwnTemp(tmp); throw e; }      // EEXIST: not ours, never touched
  try { fs.renameSync(tmp, p); }
  catch (e) { removeOwnTemp(tmp); throw e; }
}
export function baseName(p) { return path.basename(String(p)).slice(0, 120); }
