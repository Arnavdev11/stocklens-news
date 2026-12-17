// The News Admin database (kept only inside the encrypted vault) and every operation on it. Pure logic: no files, no UI.
// Main process only. Every function that changes the state validates its input and leaves the state unchanged on error.
import * as P1 from "./phase1.mjs";
import { isCategory, CATEGORY_KEYS, labelOf } from "./categories.mjs";
import { extractCompany } from "./company.mjs";
import { RIGHTS, DEFAULT_RIGHTS, rightsCheck } from "./rights.mjs";
import { duplicateCheck } from "./dedupe.mjs";
import { documentSha256, KINDS } from "./sources.mjs";
import { checkRecord, publicEntry } from "./vault.mjs";

export const APP = "stocklens-news-admin-desktop";
export const SCHEMA = 1;
export const LIMITS = Object.freeze({ COMPANY: 120, SYMBOL: 20, SOURCE_REF: 500, EXCERPT: 5000, EVIDENCE: 1000, NOTE: 500, ITEMS: 20000, BATCHES: 5000, EDITIONS: 5000, LOG: 2000 });
const SYMBOL_RE = /^[A-Z0-9][A-Z0-9&.\-]{0,19}$/;
const ID_RE = /^[a-z]_[0-9a-f]{16}$/;

export class UserError extends Error {}               // safe, specific messages for the owner

function id(prefix) { return prefix + "_" + Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(8))).toString("hex"); }
function now() { return Date.now(); }
function log(st, event, t = now()) { st.log.push({ at: P1.istStamp(t), event: String(event).slice(0, 300) }); if (st.log.length > LIMITS.LOG) st.log.splice(0, st.log.length - LIMITS.LOG); }
function str(v, max, what) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string") throw new UserError(what + " must be text.");
  const s = v.normalize("NFC").trim();
  if (!s) return null;
  if ([...s].length > max) throw new UserError(what + " is longer than " + max + " characters.");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) throw new UserError(what + " contains control characters.");
  return s;
}
function symbol(v) {
  const s = str(v, LIMITS.SYMBOL, "NSE symbol");
  if (s === null) return null;
  const u = s.toUpperCase();
  if (!SYMBOL_RE.test(u)) throw new UserError("NSE symbol may contain only letters, digits, &, . and - (or leave it empty).");
  return u;
}

export function emptyState(t = now()) {
  return { app: APP, schema: SCHEMA, created_at: P1.istStamp(t), signing: { current: null, retired: [] }, last_sequence: 0, order: 0, batches: [], items: [], editions: [], log: [] };
}

/* strict structural check of a state read from a vault (throws on anything unexpected) */
export function checkState(st) {
  const bad = (m) => { throw new UserError("the vault's contents are not a News Admin desktop database (" + m + ")"); };
  if (!st || typeof st !== "object" || st.app !== APP) bad("app");
  if (st.schema !== SCHEMA) bad("made by a newer or unknown version");
  for (const k of ["batches", "items", "editions", "log"]) if (!Array.isArray(st[k])) bad(k);
  if (!Number.isSafeInteger(st.last_sequence) || st.last_sequence < 0 || !Number.isSafeInteger(st.order)) bad("counters");
  if (!st.signing || typeof st.signing !== "object" || !Array.isArray(st.signing.retired)) bad("signing");
  if (st.signing.current !== null) checkRecord(st.signing.current);
  for (const r of st.signing.retired) if (!r || !/^k_[0-9a-f]{16}$/.test(r.key_id) || typeof r.public_key !== "string" || "wrapped_private" in r) bad("retired key");
  if (st.items.length > LIMITS.ITEMS || st.batches.length > LIMITS.BATCHES || st.editions.length > LIMITS.EDITIONS) bad("too large");
  for (const it of st.items) {
    if (!ID_RE.test(it.id) || !isCategory(it.category) || typeof it.text !== "string" || !P1.DATE_RE.test(it.edition_date) || !RIGHTS.includes(it.rights) ||
      !["draft", "approved", "rejected"].includes(it.status) || !it.source || !KINDS.includes(it.source.kind)) bad("item " + String(it && it.id).slice(0, 20));
  }
  return st;
}

// ------------------------------------------------------------------------------------------------ signing keys in the state
export function setSigningKey(st, record) {
  checkRecord(record);
  if (st.signing.current) {
    const old = st.signing.current;
    st.signing.retired.push({ key_id: old.key_id, public_key: old.public_key, created_at: old.created_at, retired_at: P1.istStamp(now()), last_sequence: old.last_sequence });
    log(st, "signing key " + old.key_id + " retired");
  }
  record.last_sequence = Math.max(record.last_sequence, st.last_sequence);
  st.signing.current = record;
  st.last_sequence = Math.max(st.last_sequence, record.last_sequence);
  log(st, "signing key " + record.key_id + " active");
}
export function trustedKeys(st) {
  if (!st.signing.current) return [];
  return [publicEntry(st.signing.current)];
}

// ------------------------------------------------------------------------------------------------ imports
/* parser result + source info -> new draft items. Returns a report for the UI. */
export function addBatch(st, { kind, name, sha256, editionDate, category, result }) {
  if (!KINDS.includes(kind) || !/^[0-9a-f]{64}$/.test(sha256)) throw new UserError("internal: bad source");
  if (!P1.DATE_RE.test(editionDate || "") || Number.isNaN(P1.dateDays(editionDate))) throw new UserError("Choose a valid edition date.");
  if (result.fatal) throw new UserError(result.problems[0] || "The file could not be imported.");
  if (st.items.length + result.items.length > LIMITS.ITEMS) throw new UserError("The vault holds too many items; reject or remove old ones first.");
  const batch = { id: id("b"), kind, name: String(name || "").slice(0, 120), sha256, imported_at: P1.istStamp(now()), edition_date: editionDate, category: category || null,
    counts: { imported: 0, held_back: result.held_back.length, problems: result.problems.length },
    report: { problems: result.problems.slice(0, 200), notes: result.notes.slice(0, 200), held_back: result.held_back.slice(0, 500).map((h) => ({ label: h.label, text: String(h.text).slice(0, 300) })) } };
  const added = [];
  for (const r of result.items) {
    const auto = extractCompany(r.text);
    let sym = null; const notes = [...(r.notes || [])];
    try { sym = symbol(r.nse_symbol); } catch (e) { notes.push("NSE symbol \"" + String(r.nse_symbol).slice(0, 20) + "\" from the file was not valid and was left empty."); }
    let company = null;
    try { company = str(r.company, LIMITS.COMPANY, "Company") ; } catch (e) { notes.push("Company from the file was not usable and was left empty."); }
    let sourceRef = null;
    try { sourceRef = str(r.source_ref, LIMITS.SOURCE_REF, "Source reference"); } catch (e) { notes.push("Source reference from the file was not usable and was left empty."); }
    if (r.origin && r.origin.file_date && r.origin.file_date !== editionDate) notes.push("The file's Date \"" + String(r.origin.file_date).slice(0, 20) + "\" differs from the edition date " + editionDate + ".");
    const textIssues = P1.textProblems(r.text);
    const it = {
      id: id("n"), batch_id: batch.id, source: { kind, sha256 }, order: ++st.order, edition_date: editionDate, category: r.category,
      text: r.text, imported_text: r.text, company: company || auto.company, company_auto: auto.company ? { company: auto.company, confidence: auto.confidence } : null,
      nse_symbol: sym, source_ref: sourceRef, source_excerpt: null, rights: DEFAULT_RIGHTS, licence_evidence: null, status: "draft",
      notes: notes.concat(textIssues.map((p) => "Text check: " + p)), origin: r.origin || {}, created_at: P1.istStamp(now()), updated_at: P1.istStamp(now()), approved_at: null, signed_in: [],
    };
    st.items.push(it); added.push(it.id);
  }
  batch.counts.imported = added.length;
  st.batches.push(batch);
  log(st, "imported " + added.length + " item(s) from " + kind + " (" + batch.id + ")" + (batch.counts.held_back ? ", " + batch.counts.held_back + " held back" : ""));
  return { batch, added };
}

/* an item typed into the app (counts as pasted text for document_sha256) */
export function addManual(st, { editionDate, category, text, textSha }) {
  if (!isCategory(category)) throw new UserError("Choose one of the six categories.");
  return addBatch(st, { kind: "text", name: "typed item", sha256: textSha, editionDate, category, result: { items: [{ category, text: str(text, 1000, "Text") || "" , notes: [] }], held_back: [], problems: [], notes: [] } });
}

// ------------------------------------------------------------------------------------------------ review
export function getItem(st, itemId) {
  const it = st.items.find((x) => x.id === itemId);
  if (!it) throw new UserError("That item no longer exists.");
  return it;
}
const EDITABLE = ["text", "category", "edition_date", "company", "nse_symbol", "source_ref", "source_excerpt", "rights", "licence_evidence"];
export function updateItem(st, itemId, fields) {
  const it = getItem(st, itemId);
  if (it.status === "approved") throw new UserError("Un-approve the item before editing it.");
  const next = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!EDITABLE.includes(k)) throw new UserError("internal: field " + k + " cannot be edited");
    if (k === "text") { const s = str(v, 1000, "Text"); if (!s) throw new UserError("The text cannot be empty."); next.text = s; }
    else if (k === "category") { if (!isCategory(v)) throw new UserError("Choose one of the six categories."); next.category = v; }
    else if (k === "edition_date") { if (typeof v !== "string" || Number.isNaN(P1.dateDays(v))) throw new UserError("Choose a valid edition date."); next.edition_date = v; }
    else if (k === "company") next.company = str(v, LIMITS.COMPANY, "Company");
    else if (k === "nse_symbol") next.nse_symbol = symbol(v);
    else if (k === "source_ref") next.source_ref = str(v, LIMITS.SOURCE_REF, "Source reference");
    else if (k === "source_excerpt") next.source_excerpt = str(v, LIMITS.EXCERPT, "Source excerpt");
    else if (k === "licence_evidence") next.licence_evidence = str(v, LIMITS.EVIDENCE, "Licence evidence");
    else if (k === "rights") { if (!RIGHTS.includes(v)) throw new UserError("Unknown rights status."); next.rights = v; }
  }
  Object.assign(it, next, { updated_at: P1.istStamp(now()) });
  if (it.status === "rejected" && "text" in next) it.status = "draft";
  return it;
}

/* everything that stands between an item and approval */
export function reviewOf(st, it) {
  const r = rightsCheck(it), d = duplicateCheck(it, st.items);
  const textIssues = P1.textProblems(it.text);
  const blocks = [...textIssues.map((p) => "Text: " + p), ...r.blocks, ...d.blocks];
  const warnings = [...r.warnings, ...d.warnings];
  if (!it.company) warnings.push("No company name (optional).");
  else if (it.company_auto && it.company === it.company_auto.company && it.company_auto.confidence !== "high") warnings.push("Company name was extracted with " + it.company_auto.confidence + " confidence; check it (optional).");
  return { blocks, warnings, duplicate_of: d.duplicate_of };
}
export function approve(st, itemId) {
  const it = getItem(st, itemId);
  if (it.status === "rejected") throw new UserError("Restore the item before approving it.");
  const rv = reviewOf(st, it);
  if (rv.blocks.length) throw new UserError("Cannot approve: " + rv.blocks[0]);
  it.status = "approved"; it.approved_at = P1.istStamp(now());
  log(st, "approved " + it.id);
  return it;
}
export function unapprove(st, itemId) { const it = getItem(st, itemId); if (it.status !== "approved") throw new UserError("The item is not approved."); it.status = "draft"; it.approved_at = null; log(st, "un-approved " + it.id); return it; }
export function reject(st, itemId) { const it = getItem(st, itemId); it.status = "rejected"; it.approved_at = null; log(st, "rejected " + it.id); return it; }
export function restore(st, itemId) { const it = getItem(st, itemId); if (it.status !== "rejected") throw new UserError("The item is not rejected."); it.status = "draft"; log(st, "restored " + it.id); return it; }

// ------------------------------------------------------------------------------------------------ editions
const catIndex = (k) => CATEGORY_KEYS.indexOf(k);
export function editionItems(st, date) {
  return st.items.filter((x) => x.status === "approved" && x.edition_date === date)
    .sort((a, b) => catIndex(a.category) - catIndex(b.category) || a.order - b.order);
}
export function nextSequence(st, t = now()) {
  const cur = st.signing.current;
  return Math.max(st.last_sequence + 1, cur ? cur.last_sequence + 1 : 0, t);
}

/* -> { payload (unsigned), items, problems[], warnings[] } for a publish edition of `date` */
export function preparePublish(st, date, t = now()) {
  const problems = [], warnings = [];
  if (!st.signing.current) problems.push("Create or migrate a signing key first.");
  if (Number.isNaN(P1.dateDays(date))) problems.push("Choose a valid edition date.");
  const items = editionItems(st, date);
  if (!items.length) problems.push("No approved items for " + date + ".");
  if (items.length > P1.MAX_ITEMS) problems.push("More than " + P1.MAX_ITEMS + " approved items for one date.");
  for (const it of items) {                                          // re-check every rule at signing time, not only at approval
    const rv = reviewOf(st, it);
    if (rv.blocks.length) problems.push("\"" + it.text.slice(0, 50) + "\": " + rv.blocks[0]);
  }
  const counts = {};
  for (const it of items) counts[it.category] = (counts[it.category] || 0) + 1;
  let document_sha256 = null;
  if (items.length) document_sha256 = documentSha256(items.map((x) => x.source));
  const payload = st.signing.current && !problems.length ? {
    action: "publish", audience: P1.AUDIENCE, document_sha256, edition_date: date, key_id: st.signing.current.key_id,
    items: items.map((x, i) => ({ category: x.category, position: i + 1, text: x.text })), sequence: nextSequence(st, t), signed_at: P1.istStamp(t),
  } : null;
  if (payload) for (const p of P1.timeProblems(payload, t)) problems.push(p);
  const prior = st.editions.filter((e) => e.edition_date === date && e.action === "publish");
  if (prior.length) warnings.push("An edition for " + date + " was already signed (sequence " + prior[prior.length - 1].sequence + "); this one will REPLACE it on the website (correction).");
  return { payload: problems.length ? null : payload, items, counts: CATEGORY_KEYS.map((k) => ({ category: k, label: labelOf(k), count: counts[k] || 0 })), document_sha256, problems, warnings };
}
export function prepareWithdraw(st, date, t = now()) {
  const problems = [];
  if (!st.signing.current) problems.push("Create or migrate a signing key first.");
  if (!st.editions.some((e) => e.edition_date === date && e.action === "publish")) problems.push("Nothing has been signed for " + date + " in this vault.");
  const payload = problems.length ? null : { action: "withdraw", audience: P1.AUDIENCE, document_sha256: null, edition_date: date, key_id: st.signing.current.key_id, items: [], sequence: nextSequence(st, t), signed_at: P1.istStamp(t) };
  if (payload) for (const p of P1.timeProblems(payload, t)) problems.push(p);
  return { payload: problems.length ? null : payload, problems };
}

/* sign with the unlocked signer, verify with Phase 1's own checker, then record. -> canonical edition text */
export async function signEdition(st, signer, payload, items, t = now()) {
  const cur = st.signing.current;
  if (!cur || signer.keyId !== cur.key_id) throw new UserError("The unlocked signing key is not this vault's current key.");
  if (payload.sequence <= st.last_sequence || payload.sequence <= cur.last_sequence) throw new UserError("internal: sequence must increase");
  const text = await P1.signEdition(payload, signer.privateKey);
  const trusted = await P1.importTrustedKeys([publicEntry(cur)]);
  const chk = await P1.checkEditionText(text, trusted, t);
  if (chk.stage !== "ok") throw new UserError("The signed edition failed the Phase 1 check: " + chk.problems[0]);
  st.last_sequence = payload.sequence; cur.last_sequence = payload.sequence;
  st.editions.push({ sequence: payload.sequence, action: payload.action, edition_date: payload.edition_date, signed_at: payload.signed_at, key_id: payload.key_id,
    payload_sha256: chk.envelope.payload_sha256, document_sha256: payload.document_sha256, item_ids: items.map((x) => x.id), count: payload.items.length, text });
  for (const it of items) it.signed_in.push(payload.sequence);
  log(st, "signed " + payload.action + " " + payload.edition_date + " sequence " + payload.sequence + " (" + payload.items.length + " items)");
  return text;
}

// ------------------------------------------------------------------------------------------------ views for the UI (no secrets exist in the state's public view)
export function itemView(st, it) {
  const rv = reviewOf(st, it);
  return { id: it.id, edition_date: it.edition_date, category: it.category, category_label: labelOf(it.category), text: it.text, imported_text: it.imported_text,
    company: it.company, company_auto: it.company_auto, nse_symbol: it.nse_symbol, source_ref: it.source_ref, source_excerpt: it.source_excerpt, rights: it.rights,
    licence_evidence: it.licence_evidence, status: it.status, notes: it.notes, source_kind: it.source.kind, batch_id: it.batch_id, signed_in: it.signed_in,
    blocks: rv.blocks, warnings: rv.warnings };
}
export function summary(st) {
  const cur = st.signing.current;
  return { signing_key: cur ? { key_id: cur.key_id, public_key: cur.public_key, created_at: cur.created_at } : null,
    retired_keys: st.signing.retired.map((r) => ({ key_id: r.key_id, retired_at: r.retired_at })), last_sequence: st.last_sequence,
    items: st.items.length, approved: st.items.filter((x) => x.status === "approved").length, editions: st.editions.length };
}
