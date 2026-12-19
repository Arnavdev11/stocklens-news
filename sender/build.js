#!/usr/bin/env node
// Builds the single-file Sender page: sender/src/* + shared/edition.js -> one HTML file with a strict, hash-based CSP.
//
//   node sender/build.js                                   default build (not configured) -> sender/StockLensNewsSender.html
//   node sender/build.js --submit-url https://stocklens-news-submit.<account-subdomain>.workers.dev --trusted-keys keys.json --out <file>
//   node sender/build.js --check                           fails if the committed default build is out of date
//
// --trusted-keys takes a file holding the PUBLIC key list: [{"key_id":"k_...","public_key":"<base64 SPKI>"}].
// --allow-insecure-loopback permits http://127.0.0.1 or http://localhost (tests only).
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as E from "../shared/edition.js";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_URL = null;                     // the committed default build has no submit address and cannot send anything
const WORKERS_DEV_RE = /^https:\/\/[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.workers\.dev$/;
const DEFAULT_OUT = join(here, "StockLensNewsSender.html");

function fail(msg) { console.error("sender/build.js: " + msg); process.exit(1); }

function parseArgs(argv) {
  const a = { submitUrl: DEFAULT_URL, keys: "[]", out: DEFAULT_OUT, check: false, loopback: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = () => { if (i + 1 >= argv.length) fail(k + " needs a value"); return argv[++i]; };
    if (k === "--submit-url") a.submitUrl = v();
    else if (k === "--trusted-keys") a.keys = readFileSync(v(), "utf8");
    else if (k === "--out") a.out = v();
    else if (k === "--check") a.check = true;
    else if (k === "--allow-insecure-loopback") a.loopback = true;
    else fail("unknown option " + k);
  }
  return a;
}

function checkUrl(s, loopback) {
  if (s === null) return null;
  let u;
  try { u = new URL(s); } catch { fail("--submit-url is not a URL"); }
  const loop = u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) fail("--submit-url must be an address only, e.g. https://stocklens-news-submit.<account-subdomain>.workers.dev");
  if (loop && loopback) return u.origin;
  if (!WORKERS_DEV_RE.test(u.origin)) fail("--submit-url must be the Worker's https://<worker>.<account-subdomain>.workers.dev address");
  return u.origin;
}

// Turn the ES module into a plain namespace object: `export function f` -> `function f`, then return every exported name.
function inlineModule(src) {
  const names = [];
  const body = src.replace(/^export\s+(async\s+function|function|const|let|class)\s+([A-Za-z_$][\w$]*)/gm, (m, kind, name) => { names.push(name); return kind + " " + name; });
  if (/^\s*(export|import)\b/m.test(body)) fail("shared/edition.js has an import/export form the inliner does not handle");
  return "const E = (() => {\n" + body + "\nreturn Object.freeze({ " + names.join(", ") + " });\n})();\n";
}

const sha = (s) => "'sha256-" + createHash("sha256").update(s, "utf8").digest("base64") + "'";

export async function build(opts) {
  const origin = checkUrl(opts.submitUrl, opts.loopback);
  let keys;
  try { keys = JSON.parse(opts.keys); } catch { fail("--trusted-keys is not valid JSON"); }
  if (!Array.isArray(keys)) fail("--trusted-keys must be a JSON list");
  keys = keys.map((k) => ({ key_id: k.key_id, public_key: k.public_key }));
  try { await E.importTrustedKeys(keys); } catch (e) { fail("--trusted-keys refused: " + (e.message || e)); }
  const normalizeLF = (text) => text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const shared = normalizeLF(readFileSync(join(here, "../shared/edition.js"), "utf8"));
  const appSrc = normalizeLF(readFileSync(join(here, "src/app.js"), "utf8"));
  const style = normalizeLF(readFileSync(join(here, "src/style.css"), "utf8"));
  const tpl = normalizeLF(readFileSync(join(here, "src/template.html"), "utf8"));
  const buildId = createHash("sha256").update(shared + appSrc + style + tpl).digest("hex").slice(0, 12);
  const config = { submit_url: origin, trusted_keys: keys, build: buildId };
  // JSON inside <script>: escape "<" so no value can close the script element
  const script = "\n" + inlineModule(shared) + "const CONFIG = Object.freeze(" + JSON.stringify(config).replace(/</g, "\\u003c") + ");\n" + appSrc;
  const csp = ["default-src 'none'", "script-src " + sha(script), "style-src " + sha(style), "connect-src " + (origin || "'none'"), "img-src 'none'", "base-uri 'none'", "form-action 'none'"].join("; ");
  for (const part of [script, style]) if (part.includes("</")) {
    if (/<\/(script|style)/i.test(part)) fail("inlined source contains a closing tag");
  }
  return tpl.replace("{{CSP}}", csp).replace("{{STYLE}}", () => style).replace("{{SCRIPT}}", () => script);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opts = parseArgs(process.argv.slice(2));
  const html = await build(opts);
  if (opts.check) {
    let committed = "";
    try { committed = readFileSync(DEFAULT_OUT, "utf8"); } catch {}
    if (committed !== html) fail("sender/StockLensNewsSender.html is out of date - run: node sender/build.js");
    console.log("sender: committed default build is up to date (" + html.length + " bytes)");
  } else {
    writeFileSync(opts.out, html);
    console.log("sender: wrote " + opts.out + " (" + html.length + " bytes) for " + (opts.submitUrl ? new URL(opts.submitUrl).origin : "no submit address (not configured)"));
  }
}
