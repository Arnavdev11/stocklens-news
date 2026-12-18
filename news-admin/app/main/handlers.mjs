// IPC request handlers (main process). Independent of Electron so they can be tested in plain Node:
// the Electron-specific parts (native dialogs, the window) are passed in as `deps`.
//
// Key material never leaves this module: the session holds the vault data key and the unlocked (non-extractable) signing key;
// replies contain only public data (key id, public key) and item/edition views. Errors shown to the owner come only from the
// app's own error classes; anything unexpected becomes a generic message.
import * as V from "../core/vault.mjs";
import * as S from "../core/store.mjs";
import * as P1 from "../core/phase1.mjs";
import { importDocx } from "../core/docx.mjs";
import { importSheet } from "../core/sheet.mjs";
import { importPaste, pasteSourceText } from "../core/paste.mjs";
import { sha256Hex, textSourceHash } from "../core/sources.mjs";
import { ZipError } from "../core/zip.mjs";
import { labelOf } from "../core/categories.mjs";
import * as F from "./files.mjs";
import { validate, InvalidRequest } from "./validate.mjs";

export const IDLE_LOCK_MS = 15 * 60 * 1000;
const SAFE = [S.UserError, V.VaultError, ZipError, F.FileError, InvalidRequest];
const GENERIC = "Something went wrong; nothing was changed.";

export function createHandlers(deps) {
  const clock = deps.clock || (() => Date.now());
  const sess = { key: null, state: null, signer: null, lastActivity: 0 };
  const need = () => { if (!sess.state) throw new S.UserError("Open the vault first."); return sess.state; };
  const needSigner = () => { need(); if (!sess.signer) throw new S.UserError("Create or migrate a signing key first."); return sess.signer; };

  function lock() { sess.key = null; sess.state = null; sess.signer = null; }
  async function persist() { F.writeVault(await V.seal(sess.key, sess.state, clock())); }
  /* run a state change; on any error the in-memory state is rolled back to the last saved copy */
  async function change(fn) {
    const before = structuredClone(sess.state);
    try { const r = await fn(sess.state); await persist(); return r; }
    catch (e) { sess.state = before; throw e; }
  }
  async function openWith(key, state) {
    S.checkState(state);
    let signer = null;
    if (state.signing.current) signer = await V.unlockSigningKey(key, state.signing.current);
    sess.key = key; sess.state = state; sess.signer = signer;
  }
  function today() { return P1.istDate(clock()); }
  function status() {
    return { vault_exists: F.vaultExists(), unlocked: !!sess.state, data_dir: F.dataDir(), today: today(), idle_lock_minutes: IDLE_LOCK_MS / 60000,
      summary: sess.state ? S.summary(sess.state) : null, trusted_keys: sess.state ? JSON.stringify(S.trustedKeys(sess.state)) : null };
  }
  async function pickOpen(title, filters) {
    const r = await deps.showOpenDialog({ title, properties: ["openFile"], filters });
    if (r.canceled || !r.filePaths || !r.filePaths[0]) return null;
    return r.filePaths[0];
  }
  async function pickSave(title, defaultPath, filters) {
    const r = await deps.showSaveDialog({ title, defaultPath, filters });
    if (r.canceled || !r.filePath) return null;
    return r.filePath;
  }
  const report = (out) => ({ batch: out.batch, added: out.added.length, items: out.added.map((i) => S.itemView(sess.state, S.getItem(sess.state, i))) });

  const H = {
    "app:status": async () => status(),

    "vault:create": async ({ password, confirm }) => {
      if (F.vaultExists()) throw new S.UserError("A vault already exists. Open it, or restore a backup.");
      const bad = V.passwordProblems(password, confirm);
      if (bad.length) throw new S.UserError(bad[0]);
      const key = await V.createKey(password), st = S.emptyState(clock());
      const made = await V.createSigningKey(key, clock());
      S.setSigningKey(st, made.record);
      F.writeVault(await V.seal(key, st, clock()));
      sess.key = key; sess.state = st; sess.signer = made.signer;
      return status();
    },
    "vault:open": async ({ password }) => {
      if (!F.vaultExists()) throw new S.UserError("No vault yet. Create one, migrate a web vault, or restore a backup.");
      const o = await V.openDoc(F.readVault(), password);
      await openWith(o.key, o.state);
      return status();
    },
    "vault:lock": async () => { lock(); return status(); },
    /* READ-ONLY diagnostics (no password, vault may be locked): never writes, never decrypts */
    "vault:check": async () => {
      const files = [];
      for (const f of F.listVaultFiles()) {
        const text = f.read();
        files.push({ name: f.name, bytes: f.bytes, modified: f.modified, ...(text === null ? { ok: false, problem: "too large" } : await V.describeDoc(text)) });
      }
      return { data_dir: F.dataDir(), files };
    },
    "vault:check-file": async () => {
      const p = await pickOpen("Choose a vault or backup file to check (read-only)", [{ name: "Vault or backup", extensions: ["vault", "prev", "txt", "json"] }, { name: "All files", extensions: ["*"] }]);
      if (!p) return { checked: false };
      const text = new TextDecoder("utf-8", { fatal: false }).decode(F.readPicked(p, F.MAX_VAULT_BYTES));
      return { checked: true, file: F.baseName(p), ...(await V.describeDoc(text)) };
    },
    "vault:change-password": async ({ current, next, confirm }) => {
      const st = need();
      // re-key: new data key, contents re-encrypted, signing key re-wrapped; the result is verified before it is written
      const r = await V.changePassword(F.readVault(), current, next, confirm, clock());
      S.checkState(r.state);
      const kid = (s) => (s.signing.current ? s.signing.current.key_id : null);
      if (kid(r.state) !== kid(st) || r.state.last_sequence !== st.last_sequence || r.state.items.length !== st.items.length || r.state.editions.length !== st.editions.length)
        throw new S.UserError("The vault file on disk does not match the open vault; nothing was changed. Lock and open the vault again.");
      F.writeVault(r.text);                                            // the open session is switched only after a successful write
      sess.key = r.key; sess.state = r.state; sess.signer = r.signer;
      return status();
    },
    "vault:backup": async () => {
      need();
      await persist();
      const p = await pickSave("Save an encrypted backup of the vault", "news-admin-backup-" + P1.istStamp(clock()).slice(0, 10) + ".vault", [{ name: "News Admin vault backup", extensions: ["vault"] }]);
      if (!p) return { saved: false };
      F.writePicked(p, F.readVault());
      return { saved: true, file: F.baseName(p) };
    },
    "vault:restore": async ({ password }) => {
      const p = await pickOpen("Choose a News Admin vault backup", [{ name: "News Admin vault backup", extensions: ["vault"] }]);
      if (!p) return { restored: false };
      const text = new TextDecoder("utf-8", { fatal: false }).decode(F.readPicked(p, F.MAX_VAULT_BYTES));
      const o = await V.openDoc(text, password);                       // must open with the given password ...
      S.checkState(o.state);                                           // ... and hold a valid database
      if (o.state.signing.current) await V.unlockSigningKey(o.key, o.state.signing.current);
      const stamp = P1.istStamp(clock()).replace(/[-:T]/g, "").slice(0, 14);
      const kept = F.keepBeforeRestore(stamp.slice(0, 8) + "-" + stamp.slice(8, 14));
      F.writeVault(text);
      await openWith(o.key, o.state);
      return { restored: true, file: F.baseName(p), previous_kept_as: kept, status: status() };
    },
    "vault:migrate-web": async ({ password }) => {
      if (F.vaultExists()) throw new S.UserError("A desktop vault already exists; migration is only for a first start.");
      const p = await pickOpen("Choose the web News Admin vault", [{ name: "News Admin web vault", extensions: ["json", "vault", "txt"] }]);
      if (!p) return { migrated: false };
      const text = new TextDecoder("utf-8", { fatal: false }).decode(F.readPicked(p, F.MAX_VAULT_BYTES));
      const web = await V.openDoc(text, password, V.V.WEB_FORMAT);
      const rec = web.state && web.state.signing;
      if (!rec) throw new S.UserError("That web vault has no signing key to migrate.");
      V.checkRecord(rec);
      await V.unlockSigningKey(web.key, rec);                          // proves the record works with this data key
      const st = S.emptyState(clock());
      S.setSigningKey(st, { ...rec });
      F.writeVault(await V.seal(web.key, st, clock()));                // same password and data key as the web vault
      await openWith(web.key, st);
      return { migrated: true, key_id: rec.key_id, status: status() };
    },

    "key:create": async () => {
      need();
      if (sess.state.signing.current) throw new S.UserError("This vault already has a signing key. Use \"Rotate\" to replace it.");
      const made = await V.createSigningKey(sess.key, clock());
      await change((st) => S.setSigningKey(st, made.record));
      sess.signer = made.signer;
      return status();
    },
    "key:rotate": async ({ password }) => {
      need();
      await V.openDoc(F.readVault(), password);                        // re-enter the password to rotate
      const made = await V.createSigningKey(sess.key, clock());
      await change((st) => S.setSigningKey(st, made.record));
      sess.signer = made.signer;
      return status();
    },
    "key:export-trusted": async () => {
      need();
      const list = S.trustedKeys(sess.state);
      if (!list.length) throw new S.UserError("No signing key yet.");
      const test = S.summary(sess.state).signing_key.test_key;           // a TEST vault's list is never offered under the production name
      const p = await pickSave(test ? "Save the PUBLIC key list of this TEST vault (TEST ONLY: never use it in production)" : "Save the PUBLIC trusted-keys list (for the Sender and the Worker)",
        test ? "TEST-ONLY-trusted-keys.json" : "trusted-keys.json", [{ name: "JSON", extensions: ["json"] }]);
      if (!p) return { saved: false };
      F.writePicked(p, JSON.stringify(list) + "\n");
      return { saved: true, file: F.baseName(p) };
    },

    "import:docx": async ({ edition_date }) => {
      need();
      const p = await pickOpen("Choose the category-wise Word document", [{ name: "Word document", extensions: ["docx"] }]);
      if (!p) return { imported: false };
      const bytes = F.readPicked(p);
      const result = importDocx(bytes);
      if (result.fatal) throw new S.UserError(result.problems[0]);
      const date = edition_date || result.suggested_date;
      if (!date) throw new S.UserError("The document's title has no date; choose the edition date and import again.");
      const out = await change((st) => S.addBatch(st, { kind: "docx", name: F.baseName(p), sha256: sha256Hex(bytes), editionDate: date, category: null, result }));
      return { imported: true, title: result.title, suggested_date: result.suggested_date, edition_date: date, ...report(out) };
    },
    "import:sheet": async ({ category, edition_date }) => {
      need();
      const p = await pickOpen("Choose the spreadsheet", [{ name: "Spreadsheet", extensions: ["xlsx", "csv"] }]);
      if (!p) return { imported: false };
      const kind = /\.csv$/i.test(p) ? "csv" : /\.xlsx$/i.test(p) ? "xlsx" : null;
      if (!kind) throw new S.UserError("Choose a .xlsx or .csv file.");
      const bytes = F.readPicked(p);
      const result = importSheet(bytes, kind, category);
      if (result.fatal) throw new S.UserError(result.problems[0]);
      const out = await change((st) => S.addBatch(st, { kind, name: F.baseName(p), sha256: sha256Hex(bytes), editionDate: edition_date, category, result }));
      return { imported: true, edition_date, batch_category: labelOf(category), ...report(out) };
    },
    "import:paste": async ({ category, edition_date, text }) => {
      need();
      const result = importPaste(text, category);
      if (result.fatal) throw new S.UserError(result.problems[0]);
      const out = await change((st) => S.addBatch(st, { kind: "text", name: "pasted text", sha256: textSourceHash(pasteSourceText(text)), editionDate: edition_date, category, result }));
      return { imported: true, edition_date, batch_category: labelOf(category), ...report(out) };
    },
    "item:add": async ({ category, edition_date, text }) => {
      need();
      const out = await change((st) => S.addManual(st, { editionDate: edition_date, category, text, textSha: textSourceHash(text.trim()) }));
      return report(out);
    },

    "items:list": async ({ edition_date, status: st }) => {
      const state = need();
      return state.items.filter((x) => (!edition_date || x.edition_date === edition_date) && (!st || x.status === st))
        .sort((a, b) => (a.edition_date < b.edition_date ? 1 : a.edition_date > b.edition_date ? -1 : a.order - b.order)).slice(0, 2000).map((x) => S.itemView(state, x));
    },
    "item:update": async ({ id, fields }) => S.itemView(sess.state, await change((st) => S.updateItem(st, id, fields))),
    "item:approve": async ({ id }) => S.itemView(sess.state, await change((st) => S.approve(st, id))),
    "item:unapprove": async ({ id }) => S.itemView(sess.state, await change((st) => S.unapprove(st, id))),
    "item:reject": async ({ id }) => S.itemView(sess.state, await change((st) => S.reject(st, id))),
    "item:restore": async ({ id }) => S.itemView(sess.state, await change((st) => S.restore(st, id))),

    "edition:preview": async ({ edition_date }) => {
      const st = need();
      const p = S.preparePublish(st, edition_date, clock());
      return { edition_date, counts: p.counts, items: p.items.map((x) => S.itemView(st, x)), document_sha256: p.document_sha256, next_sequence: S.nextSequence(st, clock()),
        problems: p.problems, warnings: p.warnings, key_id: st.signing.current ? st.signing.current.key_id : null,
        signed: st.editions.filter((e) => e.edition_date === edition_date).map(({ text, item_ids, ...e }) => e) };
    },
    "edition:sign": async ({ edition_date }) => {
      const signer = needSigner();
      const st = sess.state, t = clock();
      const prep = S.preparePublish(st, edition_date, t);
      if (prep.problems.length) throw new S.UserError("Cannot sign: " + prep.problems[0]);
      const p = await pickSave("Save the signed edition (for the Sender page)", "stocklens-edition-" + edition_date + "-" + prep.payload.sequence + ".json", [{ name: "Signed edition", extensions: ["json"] }]);
      if (!p) return { signed: false };
      const text = await change(async (s) => { const tx = await S.signEdition(s, signer, prep.payload, prep.items.map((x) => S.getItem(s, x.id)), t); F.writePicked(p, tx); return tx; });
      const env = JSON.parse(text);
      return { signed: true, file: F.baseName(p), sequence: env.payload.sequence, items: env.payload.items.length, payload_sha256: env.payload_sha256, document_sha256: env.payload.document_sha256 };
    },
    "edition:withdraw": async ({ edition_date }) => {
      const signer = needSigner();
      const t = clock();
      const prep = S.prepareWithdraw(sess.state, edition_date, t);
      if (prep.problems.length) throw new S.UserError("Cannot withdraw: " + prep.problems[0]);
      const p = await pickSave("Save the signed WITHDRAWAL (for the Sender page)", "stocklens-withdraw-" + edition_date + "-" + prep.payload.sequence + ".json", [{ name: "Signed edition", extensions: ["json"] }]);
      if (!p) return { signed: false };
      await change(async (s) => { const tx = await S.signEdition(s, signer, prep.payload, [], t); F.writePicked(p, tx); return tx; });
      return { signed: true, file: F.baseName(p), sequence: prep.payload.sequence };
    },
    "editions:list": async () => need().editions.map(({ text, item_ids, ...e }) => e).reverse(),
    "edition:save-copy": async ({ sequence }) => {
      const e = need().editions.find((x) => x.sequence === sequence);
      if (!e) throw new S.UserError("No signed edition with that sequence.");
      const p = await pickSave("Save a copy of the signed edition", "stocklens-" + (e.action === "withdraw" ? "withdraw" : "edition") + "-" + e.edition_date + "-" + e.sequence + ".json", [{ name: "Signed edition", extensions: ["json"] }]);
      if (!p) return { saved: false };
      F.writePicked(p, e.text);
      return { saved: true, file: F.baseName(p) };
    },
    "batches:list": async () => need().batches.slice().reverse().slice(0, 500),
  };

  /* the single entry point: validate, enforce idle lock, run, and return {ok, data} or {ok:false, error} */
  async function handle(channel, payload) {
    try {
      const req = validate(channel, payload);
      if (sess.state && clock() - sess.lastActivity > IDLE_LOCK_MS) lock();
      sess.lastActivity = clock();
      return { ok: true, data: await H[channel](req) };
    } catch (e) {
      const safe = SAFE.some((C) => e instanceof C);
      if (deps.log) deps.log(channel, safe ? e.constructor.name : "unexpected " + (e && e.name));
      return { ok: false, error: safe ? e.message : GENERIC };
    }
  }
  /* called every minute by the main process: drops the keys and the decrypted state after 15 idle minutes, even if the
     owner never touches the app again */
  function tick() { if (sess.state && clock() - sess.lastActivity > IDLE_LOCK_MS) { lock(); return true; } return false; }
  return { handle, lock, tick, _session: sess };
}
