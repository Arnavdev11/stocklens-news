// Strict validation of every IPC request from the renderer. A request must match its channel's schema exactly:
// no missing or extra fields, exact types, bounded lengths, enumerated values. Anything else is refused before any handler runs.
import { CATEGORY_KEYS } from "../core/categories.mjs";
import { RIGHTS } from "../core/rights.mjs";

export class InvalidRequest extends Error {}

const S = (max, min = 0, re = null) => ({ t: "string", max, min, re });
const N = (spec) => ({ ...spec, nullable: true });
const E = (values) => ({ t: "enum", values });
const DATE = S(10, 10, /^\d{4}-\d{2}-\d{2}$/);
const ID = S(18, 18, /^n_[0-9a-f]{16}$/);
const PW = S(256, 1);
const CAT = E(CATEGORY_KEYS);

const FIELDS = {
  text: S(4000, 1), category: CAT, edition_date: DATE, company: N(S(2000)), nse_symbol: N(S(2000)), source_ref: N(S(600)),
  source_excerpt: N(S(6000)), rights: E(RIGHTS), licence_evidence: N(S(1200)),
};

export const CHANNELS = Object.freeze({
  "app:status": {},
  "vault:create": { password: PW, confirm: PW },
  "vault:open": { password: PW },
  "vault:lock": {},
  "vault:check": {},
  "vault:check-file": {},
  "vault:change-password": { current: PW, next: PW, confirm: PW },
  "vault:backup": {},
  "vault:restore": { password: PW },
  "vault:migrate-web": { password: PW },
  "key:create": {},
  "key:rotate": { password: PW, confirm_text: E(["ROTATE"]) },
  "key:export-trusted": {},
  "import:docx": { edition_date: N(DATE) },
  "import:sheet": { category: CAT, edition_date: DATE },
  "import:paste": { category: CAT, edition_date: DATE, text: S(200000, 1) },
  "item:add": { category: CAT, edition_date: DATE, text: S(4000, 1) },
  "items:list": { edition_date: N(DATE), status: N(E(["draft", "approved", "rejected"])) },
  "item:update": { id: ID, fields: { t: "fields" } },
  "item:approve": { id: ID },
  "item:unapprove": { id: ID },
  "item:reject": { id: ID },
  "item:restore": { id: ID },
  "edition:preview": { edition_date: DATE },
  "edition:sign": { edition_date: DATE, confirm: E([true]) },
  "edition:withdraw": { edition_date: DATE, confirm_text: E(["WITHDRAW"]) },
  "editions:list": {},
  "edition:save-copy": { sequence: { t: "int" } },
  "batches:list": {},
});

function checkValue(spec, v, path) {
  if (spec.nullable && v === null) return;
  if (spec.t === "string") {
    if (typeof v !== "string") throw new InvalidRequest(path + ": must be text");
    if (v.length > spec.max || v.length < spec.min) throw new InvalidRequest(path + ": wrong length");
    if (spec.re && !spec.re.test(v)) throw new InvalidRequest(path + ": wrong format");
    return;
  }
  if (spec.t === "enum") { if (!spec.values.includes(v)) throw new InvalidRequest(path + ": not an allowed value"); return; }
  if (spec.t === "int") { if (!Number.isSafeInteger(v) || v < 1) throw new InvalidRequest(path + ": must be a positive whole number"); return; }
  if (spec.t === "fields") {
    if (!isPlain(v)) throw new InvalidRequest(path + ": must be an object");
    const keys = Object.keys(v);
    if (!keys.length || keys.length > Object.keys(FIELDS).length) throw new InvalidRequest(path + ": nothing to change");
    for (const k of keys) { if (!Object.hasOwn(FIELDS, k)) throw new InvalidRequest(path + ": unknown field"); checkValue(FIELDS[k], v[k], path + "." + k); }
    return;
  }
  throw new InvalidRequest(path + ": unsupported");
}
function isPlain(v) { return v !== null && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype; }

/* -> the validated payload (a fresh plain object) or throws InvalidRequest */
export function validate(channel, payload) {
  if (typeof channel !== "string" || !Object.hasOwn(CHANNELS, channel)) throw new InvalidRequest("unknown request");
  const schema = CHANNELS[channel];
  if (!isPlain(payload)) throw new InvalidRequest("request must be an object");
  const want = Object.keys(schema), got = Object.keys(payload);
  if (got.length !== want.length || !got.every((k) => Object.hasOwn(schema, k))) throw new InvalidRequest("unexpected or missing fields");
  if (JSON.stringify(payload).length > 400000) throw new InvalidRequest("request too large");
  const out = {};
  for (const k of want) { checkValue(schema[k], payload[k], k); out[k] = payload[k]; }
  return out;
}
