#!/usr/bin/env node
// CPU benchmark for the per-invocation work (Node 22, this machine). Informational only: compare with the Workers Free plan's
// 10 ms CPU per invocation. Production runs in workerd (V8, same engine); WebCrypto there is native.
import * as E from "../shared/edition.js";
import { pagesAssetHash } from "../shared/blake3.js";

const s = crypto.subtle;
const k = await s.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
const spki = new Uint8Array(await s.exportKey("spki", k.publicKey)), id = await E.keyIdOf(spki);
const trusted = await E.importTrustedKeys([{ key_id: id, public_key: E.b64encode(spki) }]);
const now = Date.now();
const time = async (n, f) => { for (let i = 0; i < 3; i++) await f(); const a = performance.now(); for (let i = 0; i < n; i++) await f(); return ((performance.now() - a) / n).toFixed(2) + " ms"; };

for (const [label, count, len] of [["typical (46 items x 120 chars)", 46, 120], ["largest allowed edition (200 items, just under 64 KiB)", 200, 230]]) {
  const items = Array.from({ length: count }, (_, i) => ({ category: E.CATEGORY_KEYS[i % 6], position: i + 1, text: ("Example Company – order worth ₹1,234 Cr, item " + i + ". ").repeat(6).slice(0, len).trim() }));
  const rows = [], texts = [];
  for (let d = 0; d < 31; d++) {
    const pl = { action: "publish", audience: E.AUDIENCE, document_sha256: "a".repeat(64), edition_date: E.istDate(now - (d - 1) * 86400000), items, key_id: id, sequence: now + d, signed_at: E.istStamp(now - 1000) };
    const t = await E.signEdition(pl, k.privateKey); texts.push(t);
    rows.push({ edition_date: pl.edition_date, sequence: pl.sequence, payload_sha256: JSON.parse(t).payload_sha256 });
  }
  const one = texts[0];
  if (E.utf8(one).length > E.MAX_ENVELOPE_BYTES) throw new Error("benchmark edition is over the size limit");
  if ((await E.checkEditionText(one, trusted, now)).stage !== "ok") throw new Error("benchmark edition does not verify");
  const index = E.canonical(E.buildFeed(rows, now, { last_sequence: now + 31, feed_version: 1 }));
  const entry = JSON.parse(index).editions[0];
  console.log(label + ": edition " + E.utf8(one).length + " bytes, feed index " + E.utf8(index).length + " bytes (31 editions)");
  console.log("  verify one edition (Worker, then again in the ledger): " + await time(100, () => E.checkEditionText(one, trusted, now)));
  console.log("  Pages asset hash of one edition (ledger, on accept):   " + await time(100, () => pagesAssetHash(E.utf8(one), "json")));
  console.log("  build the index + its asset hash (ledger publish):     " + await time(100, () => { const t = E.canonical(E.buildFeed(rows, now, { last_sequence: 1, feed_version: 1 })); return pagesAssetHash(E.utf8(t), "json"); }));
  console.log("  2 editions verified + hashed (recovery upper bound):   " + await time(20, async () => { for (let i = 0; i < 2; i++) { const r = await E.checkFeedEditionText(entry, one, trusted); if (!r.envelope) throw new Error(r.problems[0]); pagesAssetHash(E.utf8(one), "json"); } }));
}
