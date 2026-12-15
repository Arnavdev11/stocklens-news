/*
 * Worker configuration, read from the Worker's plain (non-secret) variables in wrangler.toml. The Worker holds NO credentials:
 * it reaches the ledger (Durable Object) and the feed bucket (R2) through bindings only.
 *
 *   TRUSTED_KEYS        JSON list [{key_id, public_key}] - the owner's PUBLIC signing key(s) (base64 SPKI). Empty = refuse everything.
 *   PUBLISHING_ENABLED  exactly "true" to accept editions into the ledger and publish them; anything else = verify only, refuse to publish.
 *   MIN_SEQUENCE        replay floor (whole number, default 0). Raise it after any ledger reset so older signed editions stay refused.
 *   FEED_OBJECT_KEY     the R2 object that is the public feed (default "v1/feed.json").
 */
import * as E from "../../shared/edition.js";

export const LIMITS = Object.freeze({
  MAX_BODY_BYTES: E.MAX_ENVELOPE_BYTES,
  MAX_ACCEPTED_PER_HOUR: 10,      // correctly signed editions accepted per IST hour (normal use: one or two a day)
  MAX_ACCEPTED_PER_DAY: 40,
  MAX_REFUSED_PER_HOUR: 20,       // correctly signed but refused (replay, conflict, duplicate): after this many, the ledger cools down for the hour
  RETRY_MINUTES: [1, 5, 15, 60],  // publish retry back-off; then every 60 minutes
  DAILY_MINUTE_IST: 5,            // daily rebuild at 00:05 IST, so editions leave the 30-day window even on days without news
  RECOVERY_BATCH: 2,              // editions verified per invocation while rebuilding the ledger (CPU budget)
  MAX_PROBLEMS_SHOWN: 10,
});

let cache = { raw: null, value: null };

/* env -> { trusted: Map, keyIds: [...], publishingEnabled, minSequence, feedKey } or { error } ; cached per isolate */
export async function loadConfig(env) {
  const raw = [env.TRUSTED_KEYS, env.PUBLISHING_ENABLED, env.MIN_SEQUENCE, env.FEED_OBJECT_KEY].join("\u0001");
  if (cache.raw === raw) return cache.value;
  let value;
  try {
    let list;
    try { list = JSON.parse(env.TRUSTED_KEYS || "[]"); } catch (e) { throw new Error("TRUSTED_KEYS is not valid JSON"); }
    const trusted = await E.importTrustedKeys(list);
    if (trusted.size === 0) throw new Error("no trusted signing key is configured (TRUSTED_KEYS is empty)");
    const minRaw = env.MIN_SEQUENCE === undefined || env.MIN_SEQUENCE === "" ? "0" : String(env.MIN_SEQUENCE);
    if (!/^\d{1,16}$/.test(minRaw) || !Number.isSafeInteger(+minRaw)) throw new Error("MIN_SEQUENCE must be a whole number");
    const feedKey = env.FEED_OBJECT_KEY || "v1/feed.json";
    if (!/^[a-z0-9][a-z0-9._/-]{0,100}\.json$/.test(feedKey)) throw new Error("FEED_OBJECT_KEY is not a safe object name");
    value = { trusted, keyIds: [...trusted.keys()], publishingEnabled: env.PUBLISHING_ENABLED === "true", minSequence: +minRaw, feedKey };
  } catch (e) {
    value = { error: e.message };
  }
  cache = { raw, value };
  return value;
}
