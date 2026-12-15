#!/usr/bin/env node
// Checks a live public feed the way a reader does: fetches the index and every edition file, verifies each signature against
// the trusted PUBLIC keys, and prints a summary (no news text). Read-only; needs no credentials.
//
//   node tools/check-feed.mjs https://<project>.pages.dev trusted-keys.json [--origin https://getstocklens.in]
import { readFileSync } from "node:fs";
import * as E from "../shared/edition.js";

const [base, keysFile, flag, origin] = process.argv.slice(2);
if (!base || !keysFile) { console.error("usage: check-feed.mjs <feed site> <trusted-keys.json> [--origin <site>]"); process.exit(2); }
const site = base.replace(/\/$/, "");
const trusted = await E.importTrustedKeys(JSON.parse(readFileSync(keysFile, "utf8")));
const res = await fetch(site + "/" + E.FEED_PATH, { headers: flag === "--origin" ? { origin } : {} });
if (res.status === 404) { console.log(JSON.stringify({ ok: true, editions: 0, note: "no feed published yet" })); process.exit(0); }
if (!res.ok) { console.error("feed index: HTTP " + res.status); process.exit(1); }
const cors = res.headers.get("access-control-allow-origin");
const r = await E.checkFeed(await res.text(), async (p) => { const x = await fetch(site + "/" + p); return x.ok ? await x.text() : null; }, trusted);
const out = { ok: r.problems.length === 0, editions: r.editions.length, dates: r.editions.map((e) => e.payload.edition_date), last_sequence: r.feed ? r.feed.last_sequence : null,
  feed_version: r.feed ? r.feed.feed_version : null, cors_allow_origin: cors, problems: r.problems };
console.log(JSON.stringify(out));
process.exit(out.ok ? 0 : 1);
