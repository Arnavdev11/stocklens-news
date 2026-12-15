// Test helpers: a fresh ECDSA P-256 key per test (no private key is ever stored in this repository) and synthetic editions.
import * as E from "../shared/edition.js";

export const NOW = Date.UTC(2026, 11, 9, 13, 0, 0);   // 2026-12-09 18:30 IST

export async function makeKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const keyId = await E.keyIdOf(spki), publicKey = E.b64encode(spki);
  const trusted = await E.importTrustedKeys([{ key_id: keyId, public_key: publicKey }]);
  return { privateKey: pair.privateKey, keyId, publicKey, trusted, entry: { key_id: keyId, public_key: publicKey } };
}

/* synthetic items modelled on the owner's sample layout (not real news) */
export const SAMPLE_ITEMS = [
  ["order-wins", "Coal India – Wins 975 MW solar + 2,540 MWh BESS project worth ₹8,000 Cr."],
  ["order-wins", "Example Infra – Bags ₹150 Cr metro order."],
  ["acquisitions", "Aditya Infotech – To acquire 30.66% stake in Taiwan's ThroughTek."],
  ["mergers-jvs", "Example Ltd – Approves demerger; 1:10 share entitlement."],
  ["fundraising", "Example Bank – Approves ₹700 Cr preferential issue at ₹220.53/share."],
  ["management-changes", "उदाहरण लिमिटेड – नए मुख्य कार्यकारी अधिकारी नियुक्त।"],
  ["credit-ratings", "Example Insurer – Rating upgraded to A-; outlook stable."],
];

export function publishPayload(keyId, over = {}) {
  return Object.assign({
    action: "publish", audience: E.AUDIENCE, document_sha256: "d".repeat(64), edition_date: E.istDate(NOW), key_id: keyId,
    items: SAMPLE_ITEMS.map(([category, text], i) => ({ category, position: i + 1, text })), sequence: 1, signed_at: E.istStamp(NOW - 60000),
  }, over);
}
export function withdrawPayload(keyId, over = {}) {
  return Object.assign({ action: "withdraw", audience: E.AUDIENCE, document_sha256: null, edition_date: E.istDate(NOW), key_id: keyId, items: [], sequence: 2, signed_at: E.istStamp(NOW - 60000) }, over);
}
