// Repository guards: the committed configuration is inert, no private key material is committed, the deploy renderer is strict.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "../tools/render-wrangler.mjs";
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

test("committed Worker configuration is inert", () => {
  assert.match(toml, /^TRUSTED_KEYS = "\[\]"/m);
  assert.match(toml, /^PUBLISHING_ENABLED = "false"/m);
  assert.match(toml, /^workers_dev = false$/m);
  assert.match(toml, /^preview_urls = false$/m);
  assert.match(toml, /^# routes = \[/m);
  assert.doesNotMatch(toml, /^routes\s*=/m);
  assert.match(toml, /new_sqlite_classes = \["Ledger"\]/);
  assert.doesNotMatch(toml, /account_id|api_token|kv_namespaces|d1_databases/);
});

test("no private key material, tokens or real editions are committed", () => {
  const bad = [/BEGIN [A-Z ]*PRIVATE KEY/, /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/];
  for (const f of files(ROOT)) {
    const rel = relative(ROOT, f);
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

test("deploy renderer: valid values produce the expected config", async () => {
  const k = await makeKey();
  const r = await render(toml, { NEWS_TRUSTED_KEYS: JSON.stringify([k.entry]), NEWS_SUBMIT_HOST: "submit.example-news.com", NEWS_ZONE: "example-news.com", NEWS_PUBLISHING: "false" });
  assert.deepEqual(r.problems, []);
  assert.match(r.text, /^routes = \[ \{ pattern = "submit\.example-news\.com\/v1\/\*", zone_name = "example-news\.com" \} \]$/m);
  assert.match(r.text, /^PUBLISHING_ENABLED = "false"$/m);
  const keysLine = /^TRUSTED_KEYS = (".*")$/m.exec(r.text)[1];
  assert.deepEqual(JSON.parse(JSON.parse(keysLine)), [k.entry]);
  assert.match(r.text, /^workers_dev = false$/m);
});

test("deploy renderer refuses bad values", async () => {
  const k = await makeKey();
  const ok = { NEWS_TRUSTED_KEYS: JSON.stringify([k.entry]), NEWS_SUBMIT_HOST: "submit.example-news.com", NEWS_ZONE: "example-news.com", NEWS_PUBLISHING: "true" };
  const cases = [
    [{ NEWS_TRUSTED_KEYS: "[]" }, /empty/],
    [{ NEWS_TRUSTED_KEYS: JSON.stringify([{ key_id: "k_0000000000000000", public_key: k.entry.public_key }]) }, /NEWS_TRUSTED_KEYS/],
    [{ NEWS_TRUSTED_KEYS: "not json" }, /NEWS_TRUSTED_KEYS/],
    [{ NEWS_SUBMIT_HOST: "submit.other.com" }, /inside NEWS_ZONE/],
    [{ NEWS_SUBMIT_HOST: "https://submit.example-news.com" }, /host name/],
    [{ NEWS_SUBMIT_HOST: "news.getstocklens.in", NEWS_ZONE: "getstocklens.in" }, /own domain/],
    [{ NEWS_PUBLISHING: "yes" }, /NEWS_PUBLISHING/],
    [{ NEWS_MIN_SEQUENCE: "-1" }, /NEWS_MIN_SEQUENCE/],
  ];
  for (const [over, re] of cases) {
    const r = await render(toml, Object.assign({}, ok, over));
    assert.match(r.problems.join(" "), re, JSON.stringify(over));
    assert.equal(r.text, undefined);
  }
});

test("workflows: read-only token, actions pinned to full commit SHAs, deploy is manual only", () => {
  const dir = join(ROOT, ".github/workflows");
  const names = readdirSync(dir).sort();
  assert.deepEqual(names, ["deploy-worker.yml", "test.yml"]);
  for (const n of names) {
    const y = readFileSync(join(dir, n), "utf8");
    assert.match(y, /^permissions:\n  contents: read$/m, n + " must use a read-only token");
    assert.doesNotMatch(y, /write|pull_request_target|workflow_run/, n + " must not ask for write access or privileged triggers");
    for (const m of y.matchAll(/uses:\s*(\S+)/g)) assert.match(m[1], /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, n + ": " + m[1] + " is not pinned to a commit SHA");
    assert.match(y, /persist-credentials: false/);
  }
  const t = readFileSync(join(dir, "test.yml"), "utf8");
  assert.doesNotMatch(t, /secrets\./, "the test workflow uses no secrets");
  const d = readFileSync(join(dir, "deploy-worker.yml"), "utf8");
  assert.match(d, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(d, /^\s+(push|pull_request|schedule):/m);
  assert.match(d, /environment: cloudflare-production/);
  assert.match(d, /github\.ref == 'refs\/heads\/main'/);
  assert.match(d, /default: false/);
});
