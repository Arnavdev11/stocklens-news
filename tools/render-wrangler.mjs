#!/usr/bin/env node
// Renders the deploy-time Worker configuration from the committed, inert worker/wrangler.toml plus owner-supplied values.
// Used only by .github/workflows/deploy-worker.yml (and its tests). Every value is validated. Nothing secret is involved: the
// trusted key list holds PUBLIC keys only; the Cloudflare tokens are never read or written here.
//
//   NEWS_TRUSTED_KEYS     JSON list [{"key_id":"k_...","public_key":"<base64 SPKI>"}] - the News Admin PUBLIC key(s)
//   NEWS_PUBLISHING       "true" or "false"
//   NEWS_MIN_SEQUENCE     optional, digits (replay floor; docs/RECOVERY.md)
//   CLOUDFLARE_ACCOUNT_ID the dedicated news account's ID (32 hex)
//   NEWS_PAGES_PROJECT    the Direct Upload Pages project name
//   NEWS_FEED_URL         https://<name>.pages.dev  (the project's production address)
//   NEWS_ALLOWED_ORIGIN   optional, default https://getstocklens.in (CORS for the public feed)
//
//   node tools/render-wrangler.mjs <out-file>
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as E from "../shared/edition.js";
import { testKeyProblems } from "./known-test-keys.mjs";

const PAGES_DEV_RE = /^https:\/\/[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.pages\.dev$/;
const ORIGIN_RE = /^https:\/\/[a-z0-9.-]+$/;

export async function render(base, v) {
  const problems = [];
  let keys = [];
  // GitHub VARIABLES are not masked in logs and this repository is public: a refusal must never echo any part of the value
  // (Node's JSON.parse messages quote the start of the text, which would leak the first characters of a mistakenly pasted secret).
  const rawKeys = String(v.NEWS_TRUSTED_KEYS || "").trim();
  let parsed = false;
  try { keys = JSON.parse(rawKeys); parsed = true; } catch (e) { keys = []; }
  if (!parsed || !Array.isArray(keys)) {
    keys = [];
    problems.push("NEWS_TRUSTED_KEYS must be the JSON list saved by News Admin (Vault > Save trusted-keys.json), e.g. [{\"key_id\":\"k_...\",\"public_key\":\"...\"}]" +
      (/^[0-9a-f]{32}$/i.test(rawKeys) ? ". The value looks like a 32-character Cloudflare account ID: that belongs in CLOUDFLARE_ACCOUNT_ID" : "") +
      ". (The value is not shown here.)");
  } else {
    try { await E.importTrustedKeys(keys); if (!keys.length) problems.push("NEWS_TRUSTED_KEYS is empty"); }
    catch (e) { problems.push("NEWS_TRUSTED_KEYS: " + (e.message || e)); }
    problems.push(...testKeyProblems(keys).map((p) => "NEWS_TRUSTED_KEYS: " + p));
  }
  if (v.NEWS_PUBLISHING !== "true" && v.NEWS_PUBLISHING !== "false") problems.push('NEWS_PUBLISHING must be "true" or "false"');
  const min = v.NEWS_MIN_SEQUENCE == null || v.NEWS_MIN_SEQUENCE === "" ? "0" : String(v.NEWS_MIN_SEQUENCE);
  if (!/^\d{1,15}$/.test(min)) problems.push("NEWS_MIN_SEQUENCE must be digits");
  const acct = (v.CLOUDFLARE_ACCOUNT_ID || "").trim(), project = (v.NEWS_PAGES_PROJECT || "").trim();
  const feedUrl = (v.NEWS_FEED_URL || "").trim().replace(/\/$/, ""), origin = (v.NEWS_ALLOWED_ORIGIN || "https://getstocklens.in").trim();
  if (!/^[0-9a-f]{32}$/.test(acct)) problems.push("CLOUDFLARE_ACCOUNT_ID must be the 32-character account ID");
  if (!/^[a-z0-9][a-z0-9-]{0,57}$/.test(project)) problems.push("NEWS_PAGES_PROJECT is not a Pages project name");
  if (!PAGES_DEV_RE.test(feedUrl)) problems.push("NEWS_FEED_URL must be https://<name>.pages.dev");
  if (!ORIGIN_RE.test(origin)) problems.push("NEWS_ALLOWED_ORIGIN must be an https origin such as https://getstocklens.in");
  if (problems.length) return { problems };

  const set = (text, re, line, what) => { if (!re.test(text)) throw new Error("worker/wrangler.toml: could not find " + what); return text.replace(re, line); };
  let out = base;
  // TOML basic strings accept JSON string escapes, so JSON.stringify gives a correct, fully escaped TOML string.
  const clean = JSON.stringify(keys.map((k) => ({ key_id: k.key_id, public_key: k.public_key })));
  out = set(out, /^TRUSTED_KEYS = "\[\]".*$/m, "TRUSTED_KEYS = " + JSON.stringify(clean), "the inert TRUSTED_KEYS line");
  out = set(out, /^PUBLISHING_ENABLED = "false".*$/m, "PUBLISHING_ENABLED = " + JSON.stringify(v.NEWS_PUBLISHING), "the inert PUBLISHING_ENABLED line");
  out = set(out, /^MIN_SEQUENCE = "0".*$/m, "MIN_SEQUENCE = " + JSON.stringify(min), "the MIN_SEQUENCE line");
  out = set(out, /^CF_ACCOUNT_ID = "".*$/m, "CF_ACCOUNT_ID = " + JSON.stringify(acct), "the CF_ACCOUNT_ID line");
  out = set(out, /^PAGES_PROJECT = "".*$/m, "PAGES_PROJECT = " + JSON.stringify(project), "the PAGES_PROJECT line");
  out = set(out, /^FEED_URL = "".*$/m, "FEED_URL = " + JSON.stringify(feedUrl), "the FEED_URL line");
  out = set(out, /^ALLOWED_ORIGIN = ".*$/m, "ALLOWED_ORIGIN = " + JSON.stringify(origin), "the ALLOWED_ORIGIN line");
  if (!/^workers_dev = true$/m.test(out) || !/^preview_urls = false$/m.test(out)) throw new Error("worker/wrangler.toml must keep workers_dev = true and preview_urls = false");
  if (/^\s*(routes|route|CF_API_BASE|CF_PAGES_TOKEN)\s*=/m.test(out)) throw new Error("worker/wrangler.toml must not set routes, CF_API_BASE or CF_PAGES_TOKEN");
  return { problems: [], text: "# GENERATED by tools/render-wrangler.mjs for deployment - do not commit\n" + out,
    summary: { publishing: v.NEWS_PUBLISHING, min_sequence: min, key_ids: keys.map((k) => k.key_id), pages_project: project, feed_url: feedUrl, allowed_origin: origin } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const out = process.argv[2];
  if (!out) { console.error("usage: render-wrangler.mjs <out-file>"); process.exit(1); }
  const base = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../worker/wrangler.toml"), "utf8");
  const r = await render(base, process.env);
  if (r.problems.length) { console.error("Refusing to render the deploy configuration:\n- " + r.problems.join("\n- ")); process.exit(1); }
  writeFileSync(out, r.text);
  console.log("Deploy configuration: " + JSON.stringify(r.summary));
}
