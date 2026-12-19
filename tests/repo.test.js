// Repository guards: the committed configuration is inert, no private key material is committed, the deploy renderer is strict.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../tools/render-wrangler.mjs";
import { KNOWN_TEST_KEYS } from "../tools/known-test-keys.mjs";
import { makeKey } from "./helpers.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const toml = readFileSync(join(ROOT, "worker/wrangler.toml"), "utf8");

function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if ([".git", "node_modules", ".wrangler"].includes(name)) continue;
    const p = join(dir, name);
    statSync(p).isDirectory() ? files(p, out) : out.push(p);
  }
  return out;
}

test("committed Worker configuration is inert and free-plan only", () => {
  assert.match(toml, /^TRUSTED_KEYS = "\[\]"/m);
  assert.match(toml, /^PUBLISHING_ENABLED = "false"/m);
  assert.match(toml, /^workers_dev = true$/m);                 // free workers.dev address for submissions
  assert.match(toml, /^preview_urls = false$/m);
  for (const v of ["CF_ACCOUNT_ID", "PAGES_PROJECT", "FEED_URL"]) assert.match(toml, new RegExp("^" + v + ' = ""', "m"));
  assert.match(toml, /^ALLOWED_ORIGIN = "https:\/\/getstocklens\.in"/m);
  assert.doesNotMatch(toml, /^\s*(routes?|account_id|CF_PAGES_TOKEN|CF_API_BASE)\s*=/m);
  assert.doesNotMatch(toml, /r2_buckets|kv_namespaces|d1_databases|zone_name|custom_domain/);
  assert.match(toml, /new_sqlite_classes = \["Ledger"\]/);
  assert.match(toml, /name = "SUBMIT_LIMITER"/); assert.match(toml, /name = "STATUS_LIMITER"/);
});

test("no private key material, tokens or real editions are committed", () => {
  const bad = [/BEGIN [A-Z ]*PRIVATE KEY/, /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/,
    new RegExp("MIGHAgEAMBMGByqGSM49" + "AgEGCCqGSM49AwEHBG0wawIBAQQg"),                     // a P-256 private key (PKCS#8, base64; split so this line is not itself a match)
    /(CLOUDFLARE_API_TOKEN|CF_PAGES_TOKEN|CLOUDFLARE_DEPLOY_TOKEN)\s*[:=]\s*["']?(?!test-|compat-|kit-|e2e-|fake|\$\{\{)[A-Za-z0-9_-]{30,}/];   // a real-looking token value
  for (const f of files(ROOT)) {
    const rel = relative(ROOT, f).replaceAll("\\", "/");
    if (/\.(png|jpg|ico)$/.test(rel) || rel === "package-lock.json") continue;
    const text = readFileSync(f, "utf8");
    for (const re of bad) assert.doesNotMatch(text, re, rel + " looks like it contains secret material");
    if (rel.endsWith(".json") && !rel.startsWith("schema/") && rel !== "package.json") assert.fail("unexpected JSON file committed: " + rel);
  }
});

test("source files contain no invisible control or bidirectional characters", () => {
  const re = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
  for (const f of files(ROOT)) {
    const rel = relative(ROOT, f);
    if (!/\.(js|mjs|py|html|css|md|toml|yml|json)$/.test(rel) || rel === "package-lock.json") continue;
    const text = readFileSync(f, "utf8");
    const m = re.exec(text);
    assert.equal(m, null, rel + ": invisible character U+" + (m ? m[0].codePointAt(0).toString(16).padStart(4, "0") : ""));
  }
});

const OK = (k) => ({ NEWS_TRUSTED_KEYS: JSON.stringify([k.entry]), NEWS_PUBLISHING: "false", CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  NEWS_PAGES_PROJECT: "stocklens-news-feed", NEWS_FEED_URL: "https://stocklens-news-feed.pages.dev" });

test("deploy renderer: valid values produce the expected config", async () => {
  const k = await makeKey();
  const r = await render(toml, OK(k));
  assert.deepEqual(r.problems, []);
  assert.match(r.text, /^PUBLISHING_ENABLED = "false"$/m);
  assert.match(r.text, /^FEED_URL = "https:\/\/stocklens-news-feed\.pages\.dev"$/m);
  assert.match(r.text, /^PAGES_PROJECT = "stocklens-news-feed"$/m);
  assert.match(r.text, /^CF_ACCOUNT_ID = "0123456789abcdef0123456789abcdef"$/m);
  assert.match(r.text, /^ALLOWED_ORIGIN = "https:\/\/getstocklens\.in"$/m);
  const keysLine = /^TRUSTED_KEYS = (".*")$/m.exec(r.text)[1];
  assert.deepEqual(JSON.parse(JSON.parse(keysLine)), [k.entry]);
  assert.match(r.text, /^workers_dev = true$/m);
  assert.doesNotMatch(r.text, /^routes/m);
});

test("deploy renderer refuses bad values", async () => {
  const k = await makeKey();
  const cases = [
    [{ NEWS_TRUSTED_KEYS: "[]" }, /empty/],
    [{ NEWS_TRUSTED_KEYS: JSON.stringify([{ key_id: "k_0000000000000000", public_key: k.entry.public_key }]) }, /NEWS_TRUSTED_KEYS/],
    [{ NEWS_TRUSTED_KEYS: "not json" }, /NEWS_TRUSTED_KEYS/],
    [{ NEWS_PUBLISHING: "yes" }, /NEWS_PUBLISHING/],
    [{ NEWS_MIN_SEQUENCE: "-1" }, /NEWS_MIN_SEQUENCE/],
    [{ CLOUDFLARE_ACCOUNT_ID: "abc" }, /CLOUDFLARE_ACCOUNT_ID/],
    [{ NEWS_PAGES_PROJECT: "Bad Name" }, /NEWS_PAGES_PROJECT/],
    [{ NEWS_FEED_URL: "https://feed.example.com" }, /pages\.dev/],
    [{ NEWS_FEED_URL: "http://stocklens-news-feed.pages.dev" }, /pages\.dev/],
    [{ NEWS_FEED_URL: "https://stocklens-news-feed.pages.dev/v1" }, /pages\.dev/],
    [{ NEWS_ALLOWED_ORIGIN: "http://getstocklens.in" }, /NEWS_ALLOWED_ORIGIN/],
    [{ NEWS_ALLOWED_ORIGIN: "https://getstocklens.in/news" }, /NEWS_ALLOWED_ORIGIN/],
  ];
  for (const [over, re] of cases) {
    const r = await render(toml, Object.assign(OK(k), over));
    assert.match(r.problems.join(" "), re, JSON.stringify(over));
    assert.equal(r.text, undefined);
  }
});

test("workflows: read-only token, actions pinned to full commit SHAs, deploy is manual only", () => {
  const dir = join(ROOT, ".github/workflows");
  const names = readdirSync(dir).sort();
  assert.deepEqual(names, ["deploy-worker.yml", "test.yml"]);
  for (const n of names) {
    const y = readFileSync(join(dir, n), "utf8").replace(/\r\n/g, "\n");
    assert.match(y, /^permissions:\n  contents: read$/m, n + " must use a read-only token");
    assert.doesNotMatch(y, /write|pull_request_target|workflow_run/, n + " must not ask for write access or privileged triggers");
    for (const m of y.matchAll(/uses:\s*(\S+)/g)) assert.match(m[1], /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, n + ": " + m[1] + " is not pinned to a commit SHA");
    assert.match(y, /persist-credentials: false/);
  }
  const t = readFileSync(join(dir, "test.yml"), "utf8");
  assert.doesNotMatch(t, /secrets\./, "the test workflow uses no secrets");
  const d = readFileSync(join(dir, "deploy-worker.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(d, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(d, /^\s+(push|pull_request|schedule):/m);
  assert.match(d, /environment: cloudflare-production/);
  assert.match(d, /github\.ref == 'refs\/heads\/main'/);
  assert.match(d, /default: false/);
});

// ---------------------------------------------------------------------------------------------- production readiness
const KIT_TEST_KEY = {"key_id": "k_ff67c915e6b1ec5a", "public_key": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAeaGic5+QLBRPpR3LfS0p0pSVxaF0qgG6BIKfyCzYPUNFrUlqyOf0qMPBGaYbQcCyter4v5Z/Yq6JzJz8aRm9A=="};   // the Windows test kit's PUBLIC test key (EXPECTED-trusted-keys.json)

test("deploy renderer refuses every known TEST key, even when it is a valid key", async () => {
  const k = await makeKey();
  const r = await render(toml, Object.assign(OK(k), { NEWS_TRUSTED_KEYS: JSON.stringify([KIT_TEST_KEY]) }));
  assert.match(r.problems.join(" "), /k_ff67c915e6b1ec5a is a TEST key/);
  assert.equal(r.text, undefined);
  const mixed = await render(toml, Object.assign(OK(k), { NEWS_TRUSTED_KEYS: JSON.stringify([k.entry, KIT_TEST_KEY]) }));
  assert.match(mixed.problems.join(" "), /TEST key/);                               // a production key does not excuse a test key next to it
  assert.equal(mixed.text, undefined);
  assert.deepEqual((await render(toml, OK(k))).problems, []);                       // a fresh key (as a new production vault makes) is accepted
});

test("deploy renderer never echoes the NEWS_TRUSTED_KEYS value and explains an account ID put there by mistake", async () => {
  const k = await makeKey();
  const secretish = "cfat_SHOULD-NEVER-BE-PRINTED-0123456789abcdefABCDEF";
  for (const val of [secretish, "0123456789abcdef0123456789abcdef", '{"key_id":"' + secretish + '"}', "[" + secretish, "\"" + secretish + "\""]) {
    const r = await render(toml, Object.assign(OK(k), { NEWS_TRUSTED_KEYS: val }));
    const out = r.problems.join(" ");
    assert.match(out, /NEWS_TRUSTED_KEYS/);
    assert.ok(!out.includes(secretish.slice(0, 8)) && !out.includes("0123456789abcdef0123"), "the value must not appear: " + out);
    assert.equal(r.text, undefined);
  }
  const acct = await render(toml, Object.assign(OK(k), { NEWS_TRUSTED_KEYS: "0123456789abcdef0123456789abcdef" }));
  assert.match(acct.problems.join(" "), /looks like a 32-character Cloudflare account ID/);
});

test("every key id committed in this repository is a known TEST key (production keys are never committed)", () => {
  const found = new Map();
  for (const f of files(ROOT)) {
    const rel = relative(ROOT, f);
    if (/\.(png|jpg|ico|docx)$/.test(rel)) continue;
    for (const m of readFileSync(f, "utf8").matchAll(/\bk_[0-9a-f]{16}\b/g)) if (!found.has(m[0])) found.set(m[0], rel);
  }
  for (const [id, rel] of found) assert.ok(Object.hasOwn(KNOWN_TEST_KEYS, id), id + " (in " + rel + ") is not listed in tools/known-test-keys.mjs");
  assert.ok(found.size >= 4);
});

test("no vault, exported key list or configured Sender is committed", () => {
  for (const f of files(ROOT)) {
    const rel = relative(ROOT, f);
    assert.doesNotMatch(rel, /\.vault$|\.slnvault$|(^|\/)trusted-keys\.json$|\.configured\.html$|wrangler\.deploy\.toml$|\.dev\.vars/, rel);
  }
});
