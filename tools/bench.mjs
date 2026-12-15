#!/usr/bin/env node
// CPU benchmark for the per-invocation work (Node, this machine). Informational only: compare the numbers with the Workers Free
// plan's 10 ms CPU per invocation. Production runs in workerd, whose WebCrypto is native; expect similar or lower figures.
import * as E from "../shared/edition.js";
const s = crypto.subtle;
const k = await s.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
const spki = new Uint8Array(await s.exportKey("spki", k.publicKey)), id = await E.keyIdOf(spki);
const trusted = await E.importTrustedKeys([{ key_id: id, public_key: E.b64encode(spki) }]);
const now = Date.now();
const time = async (n, f) => { for (let i = 0; i < 3; i++) await f(); const a = performance.now(); for (let i = 0; i < n; i++) await f(); return ((performance.now() - a) / n).toFixed(2) + " ms"; };
for (const [label, count, len] of [["typical (46 items x 120 chars)", 46, 120], ["largest allowed edition (200 items, just under 64 KiB)", 200, 230]]) {
  const items = Array.from({ length: count }, (_, i) => ({ category: E.CATEGORY_KEYS[i % 6], position: i + 1, text: ("Example Company – order worth ₹1,234 Cr, item " + i + ". ").repeat(6).slice(0, len).trim() }));
  const rows = [];
  for (let d = 0; d < 30; d++) {
    const pl = { action: "publish", audience: E.AUDIENCE, document_sha256: "a".repeat(64), edition_date: E.istDate(now - d * 86400000), items, key_id: id, sequence: now + d, signed_at: E.istStamp(now - 1000) };
    { const t = await E.signEdition(pl, k.privateKey); rows.push({ edition_date: pl.edition_date, sequence: pl.sequence, action: "publish", payload_sha256: JSON.parse(t).payload_sha256, envelope: t }); }
  }
  if (E.utf8(rows[0].envelope).length > E.MAX_ENVELOPE_BYTES) throw new Error("benchmark edition is over the size limit");
  const one = rows[0].envelope, feed = E.buildFeedText(rows, now, { last_sequence: now + 30, feed_version: 1 });
  const shape = E.feedShapeProblems(feed.text).feed;
  if ((await E.checkEditionText(one, trusted, now)).stage !== "ok") throw new Error("benchmark edition does not verify");
  console.log(label + ": edition " + E.utf8(one).length + " bytes, 30-day feed " + E.utf8(feed.text).length + " bytes");
  console.log("  verify one edition (Worker, then again in the ledger): " + await time(100, () => E.checkEditionText(one, trusted, now)));
  console.log("  build the 30-day feed (ledger publish):                " + await time(50, () => E.buildFeedText(rows, now, { last_sequence: 1, feed_version: 1 })));
  console.log("  recovery step (2 editions verified):                   " + await time(20, async () => { for (let i = 0; i < 2; i++) { const p = await E.feedEditionProblems(shape, i, trusted); if (p.length) throw new Error(p[0]); } }));
}
