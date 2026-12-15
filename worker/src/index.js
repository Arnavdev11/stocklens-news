/*
 * stocklens-news-submit - the submission endpoint, on its free workers.dev address. It never serves the public feed: visitors
 * read static files from the Cloudflare Pages project (<project>.pages.dev), which never run this Worker, so their reads never
 * use this Worker's request allowance and cannot exhaust it.
 *
 *   POST    /v1/editions   one signed edition (canonical JSON, at most 64 KiB). No token: the signature is the authorisation.
 *                          Header "X-StockLens-Dry-Run: 1" = verify only, never touch the ledger.
 *   OPTIONS /v1/editions   CORS pre-flight (the Sender page is a local file).
 *   GET     /v1/status     ledger status (no news text, nothing private).
 *
 * Order of checks for a submission, cheapest first, so junk never reaches storage:
 *   method/path -> per-IP rate limit -> content type -> declared length -> capped read -> UTF-8 -> configuration ->
 *   canonical structure -> signature with the pinned key -> time rules -> publishing switch -> ledger (which checks everything again).
 */
import * as E from "../../shared/edition.js";
import { loadConfig, LIMITS } from "./config.js";
export { Ledger } from "./ledger.js";

const BASE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "access-control-allow-origin": "*",
};
const CONTENT_TYPE_RE = /^(application\/json|text\/plain)\s*(;\s*charset=utf-8\s*)?$/i;

export function reply(status, body, extra) {
  return new Response(JSON.stringify(body), { status, headers: Object.assign({}, BASE_HEADERS, extra || {}) });
}
function refuse(status, code, message, extra) { return reply(status, Object.assign({ status: "refused", code, message }, extra || {})); }

/* request -> { text } or { response }. Refuses a missing/oversized length before reading, and stops reading at the cap. */
export async function readBody(request, max) {
  const len = request.headers.get("content-length");
  if (len === null) return { response: refuse(411, "length_required", "Send the edition with a Content-Length header.") };
  if (!/^\d{1,9}$/.test(len)) return { response: refuse(400, "bad_length", "Content-Length is not a number.") };
  if (+len > max) return { response: refuse(413, "too_large", "An edition may be at most " + max + " bytes.") };
  if (!request.body) return { response: refuse(400, "empty", "The request has no body.") };
  const reader = request.body.getReader(), chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await reader.cancel(); } catch (e) { /* already closed */ } return { response: refuse(413, "too_large", "An edition may be at most " + max + " bytes.") }; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0; for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes) }; }
  catch (e) { return { response: refuse(400, "not_utf8", "The edition is not valid UTF-8 text.") }; }
}

export function ledgerStub(env) { return env.LEDGER.get(env.LEDGER.idFromName("ledger-v1")); }

/* -> null when allowed, otherwise the refusal. FAILS CLOSED: a missing binding, an error or an unexpected answer refuses the
   request. (Local tests run with the binding too - Miniflare provides it - so there is no bypass mode.) The binding is
   approximate and per Cloudflare location; the ledger's quotas are the strict limit behind it. */
async function rateLimit(limiter, key) {
  let ok = false;
  try { ok = !!limiter && typeof limiter.limit === "function" && (await limiter.limit({ key })).success === true; }
  catch (e) { return refuse(503, "rate_limiter_unavailable", "Rate limiting is unavailable, so the request was refused. Try again later."); }
  if (!limiter || typeof limiter.limit !== "function") return refuse(503, "rate_limiter_unavailable", "Rate limiting is not configured, so the request was refused.");
  return ok ? null : refuse(429, "rate_limited", "Too many requests from this address. Wait a minute and try again.");
}

function summary(env) {
  const pl = env.payload, counts = {};
  for (const it of pl.items) counts[it.category] = (counts[it.category] || 0) + 1;
  return { action: pl.action, edition_date: pl.edition_date, sequence: pl.sequence, key_id: pl.key_id, items: pl.items.length, categories: counts };
}

async function submit(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const limited = await rateLimit(env.SUBMIT_LIMITER, "submit:" + ip);
  if (limited) return limited;
  if (!CONTENT_TYPE_RE.test(request.headers.get("content-type") || "")) return refuse(415, "content_type", "Send the edition as application/json (UTF-8).");
  const body = await readBody(request, LIMITS.MAX_BODY_BYTES);
  if (body.response) return body.response;
  const cfg = await loadConfig(env);
  if (cfg.error) return refuse(503, "not_configured", "This endpoint is not configured yet: " + cfg.error);
  const chk = await E.checkEditionText(body.text, cfg.trusted, Date.now());
  if (chk.stage !== "ok") {
    const status = chk.stage === "signature" ? 403 : chk.stage === "time" ? 422 : 400;
    return refuse(status, "invalid_" + chk.stage, "The edition was not accepted.", { problems: chk.problems.slice(0, LIMITS.MAX_PROBLEMS_SHOWN) });
  }
  if (request.headers.get("x-stocklens-dry-run") === "1") return reply(200, { status: "verified", dry_run: true, edition: summary(chk.envelope) });
  if (!cfg.publishingEnabled) return refuse(503, "publishing_disabled", "The signature is valid, but publishing is switched off on this endpoint.", { verified: true, edition: summary(chk.envelope) });
  const res = await ledgerStub(env).submit(body.text);
  return reply(res.code, res.body);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/v1/editions") {
        if (request.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type, x-stocklens-dry-run", "access-control-max-age": "600", "cache-control": "no-store" } });
        }
        if (request.method !== "POST") return refuse(405, "method", "Use POST.", undefined);
        return await submit(request, env);
      }
      if (url.pathname === "/v1/status") {
        if (request.method !== "GET") return refuse(405, "method", "Use GET.");
        const ip = request.headers.get("cf-connecting-ip") || "unknown";
        const limited = await rateLimit(env.STATUS_LIMITER, "status:" + ip);
        if (limited) return limited;
        const cfg = await loadConfig(env);
        if (cfg.error) return reply(200, { configured: false, error: cfg.error });
        return reply(200, await ledgerStub(env).status());
      }
      return refuse(404, "not_found", "Not found.");
    } catch (e) {
      // never echo internals. The outcome may be unknown (e.g. the ledger committed but the reply was lost): resending the SAME
      // file is always safe - the ledger answers "already_accepted" for an edition it already holds.
      return refuse(500, "internal", "The request could not be completed. Check /v1/status, then send the same file again (that is always safe).");
    }
  },
};
