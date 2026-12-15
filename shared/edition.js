/*
 * shared/edition.js - the one definition of a signed GetStockLens news edition and of the public feed.
 *
 * Used unchanged by the Cloudflare Worker (worker/src), the Sender page (sender/, inlined at build time), the tests, and later by
 * the News Admin (signing) and the GetStockLens #news page (display). No dependencies: only standard Web APIs (crypto.subtle,
 * TextEncoder/TextDecoder, atob/btoa), which exist in Workers, browsers and Node 20+.
 *
 * An edition file is ONE canonical JSON object (keys sorted, no whitespace, UTF-8):
 *   { format: "stocklens-news-edition", version: 1,
 *     payload: { action: "publish"|"withdraw", audience: "getstocklens.in", document_sha256: hex64|null,
 *                edition_date: "YYYY-MM-DD", items: [{category, position, text}], key_id: "k_" + 16 hex,
 *                sequence: safe integer >= 1, signed_at: "YYYY-MM-DDTHH:MM:SS+05:30" },
 *     payload_sha256: hex SHA-256 of the canonical payload bytes,
 *     signature: base64 of the 64-byte ECDSA P-256 / SHA-256 signature (IEEE P1363 r||s, as WebCrypto produces) over those bytes }
 * The public key is NOT in the file: it is pinned by whoever verifies (the Worker's TRUSTED_KEYS, the website, the Sender).
 * key_id = "k_" + the first 16 hex digits of SHA-256(SPKI DER of the public key) - the same rule as the News Admin.
 */

export const FORMAT = "stocklens-news-edition";
export const FEED_FORMAT = "stocklens-news-feed";
export const VERSION = 1;
export const AUDIENCE = "getstocklens.in";
export const MAX_ENVELOPE_BYTES = 64 * 1024;      // one edition; the Worker refuses anything larger before reading it
export const MAX_FEED_BYTES = 256 * 1024;          // the feed index (about 200 bytes per edition)
export const MAX_ITEMS = 200;                      // items in one edition
export const MAX_TEXT_CHARS = 1000;                // code points in one item
export const WINDOW_DAYS = 30;                     // the feed shows editions dated within the last 30 days (IST), today included
export const MAX_SIGNED_AGE_HOURS = 72;            // a signed edition must be submitted within 72 hours of signing
export const MAX_FUTURE_MINUTES = 10;              // clock tolerance for signed_at
export const MAX_EDITION_DAYS_AHEAD = 1;           // an edition may be dated at most one day ahead (prepared the evening before)

/* The six website categories, in display order. Keys are what the edition stores; labels are what the website shows. */
export const CATEGORIES = Object.freeze([
  Object.freeze({ key: "order-wins", label: "Order Wins" }),
  Object.freeze({ key: "acquisitions", label: "Acquisitions" }),
  Object.freeze({ key: "mergers-jvs", label: "Mergers & JVs" }),
  Object.freeze({ key: "fundraising", label: "Fundraising" }),
  Object.freeze({ key: "management-changes", label: "Management Changes" }),
  Object.freeze({ key: "credit-ratings", label: "Credit Ratings" }),
]);
export const CATEGORY_KEYS = Object.freeze(CATEGORIES.map((c) => c.key));
export const ACTIONS = Object.freeze(["publish", "withdraw"]);

const TOP_KEYS = ["format", "payload", "payload_sha256", "signature", "version"];
const PAYLOAD_KEYS = ["action", "audience", "document_sha256", "edition_date", "items", "key_id", "sequence", "signed_at"];
const ITEM_KEYS = ["category", "position", "text"];
const FEED_KEYS = ["as_of", "audience", "editions", "feed_version", "format", "generated_at", "last_sequence", "version", "window_days"];
const FEED_ENTRY_KEYS = ["edition_date", "path", "payload_sha256", "sequence"];
export const KEY_ID_RE = /^k_[0-9a-f]{16}$/;
export const SHA_RE = /^[0-9a-f]{64}$/;
export const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
export const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+05:30$/;
const B64_SIG_RE = /^[A-Za-z0-9+/]{86}==$/;
const IST_MS = 330 * 60000;

/* ---------- canonical JSON (byte-identical to NA.publication.canonical in the News Admin) ---------- */
export function canonical(v) {
  if (v === null) return "null";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("canonical: only safe integers are allowed");
    return String(v);
  }
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
  }
  throw new Error("canonical: unsupported value");
}

export function utf8(s) { return new TextEncoder().encode(s); }
export function b64encode(bytes) {
  const u = new Uint8Array(bytes); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64decode(s) {
  const bin = atob(s), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
export async function sha256Hex(bytes) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(h, (b) => (b < 16 ? "0" : "") + b.toString(16)).join("");
}
export async function keyIdOf(spkiBytes) { return "k_" + (await sha256Hex(spkiBytes)).slice(0, 16); }

/* ---------- dates (IST, UTC+05:30, no daylight saving) ---------- */
function pad(n) { return (n < 10 ? "0" : "") + n; }
export function validYmd(y, m, d) {
  if (y < 2000 || y > 2999 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
export function istDate(ms) { const t = new Date(ms + IST_MS); return t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1) + "-" + pad(t.getUTCDate()); }
export function istStamp(ms) {
  const t = new Date(Math.floor(ms / 1000) * 1000 + IST_MS);
  return istDate(ms) + "T" + pad(t.getUTCHours()) + ":" + pad(t.getUTCMinutes()) + ":" + pad(t.getUTCSeconds()) + "+05:30";
}
export function stampMs(s) {
  const m = STAMP_RE.exec(s); if (!m || !validYmd(+m[1], +m[2], +m[3]) || +m[4] > 23 || +m[5] > 59 || +m[6] > 59) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - IST_MS;
}
export function dateDays(s) { const m = DATE_RE.exec(s); if (!m || !validYmd(+m[1], +m[2], +m[3])) return NaN; return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000; }
/* the first edition_date still inside the window on IST day `today` */
export function windowStart(today) { return istDate((dateDays(today) - (WINDOW_DAYS - 1)) * 86400000 - IST_MS + 12 * 3600000); }

/* ---------- item text: kept exactly as written; only things that cannot be shown safely or unambiguously are refused ---------- */
// C0/C1 controls (includes tab, CR, LF), line/paragraph separators, bidirectional embeddings/overrides/isolates, BOM.
const FORBIDDEN_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const EDGE_SPACE_RE = /^\s|\s$/;
export function textProblems(t) {
  if (typeof t !== "string") return ["not text"];
  if (t.length === 0) return ["empty"];
  const p = [];
  if (FORBIDDEN_RE.test(t)) p.push("contains a control, line-break, bidirectional-override or BOM character");
  if (LONE_SURROGATE_RE.test(t)) p.push("contains an invalid (unpaired) character");
  if (EDGE_SPACE_RE.test(t)) p.push("starts or ends with a space");
  if ([...t].length > MAX_TEXT_CHARS) p.push("longer than " + MAX_TEXT_CHARS + " characters");
  return p;
}

function exactKeys(o, keys) {
  return !!o && typeof o === "object" && !Array.isArray(o) && Object.getPrototypeOf(o) === Object.prototype &&
    Object.keys(o).sort().join("\u0000") === keys.join("\u0000");
}

/* ---------- structure ---------- */
/* -> problems ([] when the envelope has exactly the edition structure). Never throws. */
export function structureProblems(env) {
  const p = [];
  if (!exactKeys(env, TOP_KEYS)) return ["envelope: must have exactly the keys " + TOP_KEYS.join(", ")];
  if (env.format !== FORMAT) p.push("format: must be " + FORMAT);
  if (env.version !== VERSION) p.push("version: must be " + VERSION);
  if (typeof env.payload_sha256 !== "string" || !SHA_RE.test(env.payload_sha256)) p.push("payload_sha256: must be 64 lowercase hex digits");
  if (typeof env.signature !== "string" || !B64_SIG_RE.test(env.signature)) p.push("signature: must be a 64-byte base64 signature");
  const pl = env.payload;
  if (!exactKeys(pl, PAYLOAD_KEYS)) { p.push("payload: must have exactly the keys " + PAYLOAD_KEYS.join(", ")); return p; }
  if (pl.audience !== AUDIENCE) p.push("audience: must be " + AUDIENCE);
  if (typeof pl.key_id !== "string" || !KEY_ID_RE.test(pl.key_id)) p.push("key_id: must look like k_ followed by 16 hex digits");
  if (!Number.isSafeInteger(pl.sequence) || pl.sequence < 1) p.push("sequence: must be a positive whole number");
  if (typeof pl.signed_at !== "string" || Number.isNaN(stampMs(pl.signed_at))) p.push("signed_at: must be an IST time like 2026-12-09T18:30:00+05:30");
  if (typeof pl.edition_date !== "string" || Number.isNaN(dateDays(pl.edition_date))) p.push("edition_date: must be a real date like 2026-12-09");
  if (!ACTIONS.includes(pl.action)) p.push("action: must be publish or withdraw");
  if (!Array.isArray(pl.items)) { p.push("items: must be a list"); return p; }
  if (pl.action === "withdraw") {
    if (pl.items.length !== 0) p.push("items: a withdrawal has no items");
    if (pl.document_sha256 !== null) p.push("document_sha256: must be null for a withdrawal");
    return p;
  }
  if (pl.action === "publish") {
    if (typeof pl.document_sha256 !== "string" || !SHA_RE.test(pl.document_sha256)) p.push("document_sha256: must be 64 lowercase hex digits");
    if (pl.items.length < 1) p.push("items: an edition needs at least one item");
    if (pl.items.length > MAX_ITEMS) p.push("items: at most " + MAX_ITEMS + " items in one edition");
    pl.items.forEach((it, i) => {
      if (!exactKeys(it, ITEM_KEYS)) { p.push("item " + (i + 1) + ": must have exactly the keys " + ITEM_KEYS.join(", ")); return; }
      if (it.position !== i + 1) p.push("item " + (i + 1) + ": position must be " + (i + 1) + " (items are numbered in document order)");
      if (!CATEGORY_KEYS.includes(it.category)) p.push("item " + (i + 1) + ": unknown category");
      for (const t of textProblems(it.text)) p.push("item " + (i + 1) + ": text " + t);
    });
  }
  return p;
}

/* text -> { envelope, problems }. The text must be exactly the canonical form of the object it holds (so duplicate keys,
   extra whitespace or a second encoding of the same object are refused), and at most MAX_ENVELOPE_BYTES of UTF-8. */
export function parseEnvelopeText(text) {
  if (typeof text !== "string") return { envelope: null, problems: ["not text"] };
  if (utf8(text).length > MAX_ENVELOPE_BYTES) return { envelope: null, problems: ["too large: an edition may be at most " + MAX_ENVELOPE_BYTES + " bytes"] };
  let env;
  try { env = JSON.parse(text); } catch (e) { return { envelope: null, problems: ["not valid JSON"] }; }
  let canon;
  try { canon = canonical(env); } catch (e) { return { envelope: null, problems: ["not canonical: " + e.message] }; }
  if (canon !== text) return { envelope: null, problems: ["not canonical: the file must be exactly as the News Admin wrote it"] };
  const problems = structureProblems(env);
  return { envelope: problems.length ? null : env, problems };
}

/* ---------- keys and signatures ---------- */
const EC = { name: "ECDSA", namedCurve: "P-256" }, SIGN = { name: "ECDSA", hash: "SHA-256" };
const SPKI_PREFIX = "3059301306072a8648ce3d020106082a8648ce3d030107034200";
/* [{key_id, public_key}] (public_key = base64 SPKI DER) -> Map key_id -> CryptoKey. Throws on any malformed or mismatched entry. */
export async function importTrustedKeys(list) {
  if (!Array.isArray(list)) throw new Error("trusted keys: must be a list");
  const out = new Map();
  for (const k of list) {
    if (!exactKeys(k, ["key_id", "public_key"]) || !KEY_ID_RE.test(k.key_id) || typeof k.public_key !== "string") throw new Error("trusted keys: each entry needs exactly key_id and public_key");
    const spki = b64decode(k.public_key);
    const hex = Array.from(spki.subarray(0, 26), (b) => (b < 16 ? "0" : "") + b.toString(16)).join("");
    if (spki.length !== 91 || hex !== SPKI_PREFIX) throw new Error("trusted keys: " + k.key_id + " is not an uncompressed P-256 public key");
    if ((await keyIdOf(spki)) !== k.key_id) throw new Error("trusted keys: key_id " + k.key_id + " does not match its public key");
    if (out.has(k.key_id)) throw new Error("trusted keys: " + k.key_id + " is listed twice");
    out.set(k.key_id, await crypto.subtle.importKey("spki", spki, EC, false, ["verify"]));
  }
  return out;
}

/* envelope (structurally valid) + Map key_id -> CryptoKey -> problems ([] when hash, key and signature all check) */
export async function signatureProblems(env, trusted) {
  const bytes = utf8(canonical(env.payload));
  if ((await sha256Hex(bytes)) !== env.payload_sha256) return ["payload_sha256: does not match the payload"];
  const key = trusted.get(env.payload.key_id);
  if (!key) return ["key_id: " + env.payload.key_id + " is not a trusted signing key"];
  let ok = false;
  try { ok = await crypto.subtle.verify(SIGN, key, b64decode(env.signature), bytes); } catch (e) { ok = false; }
  return ok ? [] : ["signature: not valid for this payload and key"];
}

/* time rules, against `nowMs`: signed recently, not in the future, edition date inside the window and not too far ahead */
export function timeProblems(pl, nowMs) {
  const p = [], signed = stampMs(pl.signed_at);
  if (signed > nowMs + MAX_FUTURE_MINUTES * 60000) p.push("signed_at: in the future (check the computer's clock)");
  if (nowMs - signed > MAX_SIGNED_AGE_HOURS * 3600000) p.push("signed_at: signed more than " + MAX_SIGNED_AGE_HOURS + " hours ago; sign it again");
  const today = istDate(nowMs), d = dateDays(pl.edition_date), t = dateDays(today);
  if (d > t + MAX_EDITION_DAYS_AHEAD) p.push("edition_date: more than " + MAX_EDITION_DAYS_AHEAD + " day ahead");
  if (d < t - (WINDOW_DAYS - 1)) p.push("edition_date: older than the " + WINDOW_DAYS + "-day window");
  return p;
}

/* full check of one edition text: structure, then signature; time only when nowMs is given */
export async function checkEditionText(text, trusted, nowMs) {
  const { envelope, problems } = parseEnvelopeText(text);
  if (!envelope) return { envelope: null, problems, stage: "structure" };
  const sp = await signatureProblems(envelope, trusted);
  if (sp.length) return { envelope: null, problems: sp, stage: "signature" };
  if (nowMs !== undefined) {
    const tp = timeProblems(envelope.payload, nowMs);
    if (tp.length) return { envelope: null, problems: tp, stage: "time" };
  }
  return { envelope, problems: [], stage: "ok" };
}

/* signing (tests now; the News Admin in phase 2). privateKey: a WebCrypto ECDSA P-256 private CryptoKey. */
export async function signEdition(payload, privateKey) {
  const bytes = utf8(canonical(payload));
  const sig = new Uint8Array(await crypto.subtle.sign(SIGN, privateKey, bytes));
  const env = { format: FORMAT, version: VERSION, payload, payload_sha256: await sha256Hex(bytes), signature: b64encode(sig) };
  return canonical(env);
}

/* ---------- the public feed ----------
   The feed is a set of static files on Cloudflare Pages:
     v1/feed.json                         the index (small; changes on every publish)
     v1/editions/<payload_sha256>.json    one file per active edition, its exact signed canonical text (never changes)
   The index lists the active editions: dated within the last 30 IST days (today included) or at most 1 day ahead, newest
   date first, one per date. The index itself is not signed; every reader verifies each edition file's signature and that it
   matches its index entry, and ignores anything that does not. */
export const EDITION_DIR = "v1/editions/";
export const FEED_PATH = "v1/feed.json";
export function editionPath(payloadSha256) { return EDITION_DIR + payloadSha256 + ".json"; }

/* rows [{ edition_date, sequence, payload_sha256, action? }] -> the index object for the IST day of nowMs */
export function buildFeed(rows, nowMs, info) {
  if (!Number.isSafeInteger(info.last_sequence) || !Number.isSafeInteger(info.feed_version)) throw new Error("feed counters must be safe integers");
  const today = istDate(nowMs), from = windowStart(today), last = dateDays(today) + MAX_EDITION_DAYS_AHEAD;
  const editions = rows
    .filter((r) => (r.action === undefined || r.action === "publish") && r.edition_date >= from && dateDays(r.edition_date) <= last)
    .sort((a, b) => (a.edition_date < b.edition_date ? 1 : a.edition_date > b.edition_date ? -1 : b.sequence - a.sequence))
    .map((r) => ({ edition_date: r.edition_date, path: editionPath(r.payload_sha256), payload_sha256: r.payload_sha256, sequence: r.sequence }));
  return {
    format: FEED_FORMAT, version: VERSION, audience: AUDIENCE, window_days: WINDOW_DAYS, as_of: today, generated_at: istStamp(nowMs),
    last_sequence: info.last_sequence, feed_version: info.feed_version, editions,
  };
}
/* identifies what visitors see (each payload_sha256 fixes that edition's exact content); used to skip needless deploys */
export function feedContentId(feed) { return feed.editions.map((e) => e.payload_sha256).join(","); }

/* index text -> { feed, problems }. Checks the index's own shape (no edition file is read). */
export function checkFeedIndexText(text) {
  if (typeof text !== "string" || utf8(text).length > MAX_FEED_BYTES) return { feed: null, problems: ["feed: missing or too large"] };
  let f; try { f = JSON.parse(text); } catch (e) { return { feed: null, problems: ["feed: not valid JSON"] }; }
  if (!exactKeys(f, FEED_KEYS) || f.format !== FEED_FORMAT || f.version !== VERSION || f.audience !== AUDIENCE || f.window_days !== WINDOW_DAYS ||
      !Array.isArray(f.editions) || !Number.isSafeInteger(f.last_sequence) || !Number.isSafeInteger(f.feed_version) ||
      Number.isNaN(dateDays(f.as_of)) || Number.isNaN(stampMs(f.generated_at))) return { feed: null, problems: ["feed: not a " + FEED_FORMAT + " v1 document"] };
  const seen = new Set();
  for (const [i, e] of f.editions.entries()) {
    const n = "feed entry " + (i + 1) + ": ";
    if (!exactKeys(e, FEED_ENTRY_KEYS) || typeof e.payload_sha256 !== "string" || !SHA_RE.test(e.payload_sha256) || e.path !== editionPath(e.payload_sha256) ||
        typeof e.edition_date !== "string" || Number.isNaN(dateDays(e.edition_date)) || !Number.isSafeInteger(e.sequence) || e.sequence < 1)
      return { feed: null, problems: [n + "malformed"] };
    if (seen.has(e.edition_date)) return { feed: null, problems: [n + "two editions for " + e.edition_date] };
    seen.add(e.edition_date);
    if (e.sequence > f.last_sequence) return { feed: null, problems: [n + "sequence above the feed's last_sequence"] };
  }
  return { feed: f, problems: [] };
}

/* one index entry + the text of its edition file -> { envelope, problems }. The file must be the exact canonical signed edition,
   a publish, trusted, and agree with the entry (hash, date, sequence). Time rules are not applied: an edition stays valid
   after its submission window; the window is applied by the index. */
export async function checkFeedEditionText(entry, text, trusted) {
  const { envelope, problems } = parseEnvelopeText(text);
  if (!envelope) return { envelope: null, problems: problems.map((p) => entry.edition_date + ": " + p) };
  const pl = envelope.payload;
  if (pl.action !== "publish") return { envelope: null, problems: [entry.edition_date + ": only published editions belong in a feed"] };
  if (envelope.payload_sha256 !== entry.payload_sha256 || pl.edition_date !== entry.edition_date || pl.sequence !== entry.sequence)
    return { envelope: null, problems: [entry.edition_date + ": the edition file does not match its feed entry"] };
  const gp = await signatureProblems(envelope, trusted);
  return gp.length ? { envelope: null, problems: gp.map((p) => entry.edition_date + ": " + p) } : { envelope, problems: [] };
}

/* the whole feed: index text + a function path -> edition text (or null). -> { feed, editions, problems } */
export async function checkFeed(indexText, readEdition, trusted) {
  const idx = checkFeedIndexText(indexText);
  if (!idx.feed) return { feed: null, editions: [], problems: idx.problems };
  const editions = [], problems = [];
  for (const e of idx.feed.editions) {
    const text = await readEdition(e.path);
    if (typeof text !== "string") { problems.push(e.edition_date + ": edition file missing"); continue; }
    const r = await checkFeedEditionText(e, text, trusted);
    if (r.envelope) editions.push(r.envelope); else problems.push(...r.problems);
  }
  return { feed: problems.length ? null : idx.feed, editions, problems };
}

export function categoryLabel(key) { const c = CATEGORIES.find((x) => x.key === key); return c ? c.label : null; }
