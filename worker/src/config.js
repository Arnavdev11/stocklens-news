/*
 * Worker configuration. Plain variables come from wrangler.toml (rendered at deploy time); the one secret, CF_PAGES_TOKEN, is set
 * by the owner in the Cloudflare dashboard and is used only by the ledger to deploy the feed to Pages.
 *
 *   TRUSTED_KEYS        JSON list [{key_id, public_key}] - the owner's PUBLIC signing key(s) (base64 SPKI). Empty = refuse everything.
 *   PUBLISHING_ENABLED  exactly "true" to accept editions into the ledger and publish them; anything else = verify only.
 *   MIN_SEQUENCE        replay floor (whole number, default 0). Raise it after any ledger reset so older signed editions stay refused.
 *   CF_ACCOUNT_ID       the dedicated news account (32 hex).
 *   PAGES_PROJECT       the Direct Upload Pages project that serves the feed.
 *   FEED_URL            https://<project>.pages.dev - read only for ledger recovery.
 *   ALLOWED_ORIGIN      https origin allowed by CORS to read the feed (default https://getstocklens.in).
 *   CF_PAGES_TOKEN      SECRET. Cloudflare API token with "Cloudflare Pages: Edit".
 *   CF_API_BASE         NOT set in production (defaults to the official API). Tests point it, and FEED_URL, at 127.0.0.1.
 */
import * as E from "../../shared/edition.js";

export const LIMITS = Object.freeze({
  MAX_BODY_BYTES: E.MAX_ENVELOPE_BYTES,
  MAX_ACCEPTED_PER_HOUR: 10,      // correctly signed editions accepted per IST hour (normal use: one or two a day)
  MAX_ACCEPTED_PER_DAY: 40,
  MAX_REFUSED_PER_HOUR: 20,       // correctly signed but refused (replay, conflict, duplicate): after this many, the ledger cools down for the hour
  RETRY_MINUTES: [1, 5, 15, 60],  // publish retry back-off; then every 60 minutes
  DAILY_MINUTE_IST: 5,            // daily rebuild at 00:05 IST, so editions leave the 30-day window even on days without news
  MAX_DEPLOYS_PER_MONTH: 450,     // Pages Free allows 500 builds/deploys a month; keep a margin (docs/LIMITS.md)
  RECOVERY_BATCH: 4,              // while rebuilding the ledger, at most 4 editions are verified per invocation ...
  RECOVERY_BYTES: 32 * 1024,      // ... and the step ends once 32 KiB have been verified (worst case under 96 KiB per step, ~5 ms CPU)
  MAX_PROBLEMS_SHOWN: 10,
});

export const OFFICIAL_API_BASE = "https://api.cloudflare.com/client/v4";
const LOOPBACK_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/;        // local tests only; unreachable from Cloudflare
const PAGES_DEV_RE = /^https:\/\/[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev$/;
const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+(:\d{2,5})?$/;

let cache = { raw: null, value: null };

/* env -> config or { error }; cached per isolate.
   config = { trusted, keyIds, publishingEnabled, minSequence, pages: { apiBase, accountId, project, token, feedUrl, allowedOrigin } | null,
              pagesProblem } - pages is null (with pagesProblem saying why) when the Pages settings are incomplete; publishing then
   refuses to start ("not_configured") while verify-only mode keeps working. */
export async function loadConfig(env) {
  const raw = [env.TRUSTED_KEYS, env.PUBLISHING_ENABLED, env.MIN_SEQUENCE, env.CF_ACCOUNT_ID, env.PAGES_PROJECT, env.FEED_URL, env.ALLOWED_ORIGIN,
    env.CF_API_BASE, env.CF_PAGES_TOKEN].join("\u0001");
  if (cache.raw === raw) return cache.value;
  let value;
  try {
    let list;
    try { list = JSON.parse(env.TRUSTED_KEYS || "[]"); } catch (e) { throw new Error("TRUSTED_KEYS is not valid JSON"); }
    const trusted = await E.importTrustedKeys(list);
    if (trusted.size === 0) throw new Error("no trusted signing key is configured (TRUSTED_KEYS is empty)");
    const minRaw = env.MIN_SEQUENCE === undefined || env.MIN_SEQUENCE === "" ? "0" : String(env.MIN_SEQUENCE);
    if (!/^\d{1,16}$/.test(minRaw) || !Number.isSafeInteger(+minRaw)) throw new Error("MIN_SEQUENCE must be a whole number");
    const { pages, problem } = pagesConfig(env);
    const publishingEnabled = env.PUBLISHING_ENABLED === "true";
    if (publishingEnabled && !pages) throw new Error("publishing is switched on but the Pages settings are incomplete: " + problem);
    value = { trusted, keyIds: [...trusted.keys()], publishingEnabled, minSequence: +minRaw, pages, pagesProblem: problem };
  } catch (e) {
    value = { error: e.message };
  }
  cache = { raw, value };
  return value;
}

function pagesConfig(env) {
  const apiBase = env.CF_API_BASE || OFFICIAL_API_BASE;
  const fail = (problem) => ({ pages: null, problem });
  if (apiBase !== OFFICIAL_API_BASE && !LOOPBACK_RE.test(apiBase)) return fail("CF_API_BASE must be " + OFFICIAL_API_BASE);
  if (!/^[0-9a-f]{32}$/.test(env.CF_ACCOUNT_ID || "")) return fail("CF_ACCOUNT_ID is missing or malformed");
  if (!/^[a-z0-9][a-z0-9-]{0,57}$/.test(env.PAGES_PROJECT || "")) return fail("PAGES_PROJECT is missing or malformed");
  const feedUrl = env.FEED_URL || "";
  if (!PAGES_DEV_RE.test(feedUrl) && !LOOPBACK_RE.test(feedUrl)) return fail("FEED_URL must be https://<project>.pages.dev");
  if ((apiBase === OFFICIAL_API_BASE) !== PAGES_DEV_RE.test(feedUrl)) return fail("CF_API_BASE and FEED_URL must both be production or both be local test addresses");
  const allowedOrigin = env.ALLOWED_ORIGIN || "https://getstocklens.in";
  if (!ORIGIN_RE.test(allowedOrigin)) return fail("ALLOWED_ORIGIN must be an https origin");
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(env.CF_PAGES_TOKEN || "")) return fail("the CF_PAGES_TOKEN secret is missing");
  return { pages: { apiBase, accountId: env.CF_ACCOUNT_ID, project: env.PAGES_PROJECT, token: env.CF_PAGES_TOKEN, feedUrl, allowedOrigin }, problem: null };
}
