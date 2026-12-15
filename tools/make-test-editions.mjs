#!/usr/bin/env node
// TEST ONLY. Creates a throwaway P-256 key pair and synthetic signed editions in <dir>, for the end-to-end Sender test.
// The private key is never written anywhere; it lives only in this process. Nothing here is real news.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as E from "../shared/edition.js";

const dir = process.argv[2];
if (!dir) { console.error("usage: make-test-editions.mjs <dir>"); process.exit(1); }
mkdirSync(dir, { recursive: true });
const subtle = globalThis.crypto.subtle;
const gen = () => subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
const main = await gen(), other = await gen();
const spki = new Uint8Array(await subtle.exportKey("spki", main.publicKey));
const keyId = await E.keyIdOf(spki);
const otherId = await E.keyIdOf(new Uint8Array(await subtle.exportKey("spki", other.publicKey)));
writeFileSync(join(dir, "trusted-keys.json"), JSON.stringify([{ key_id: keyId, public_key: E.b64encode(spki) }]));

const now = Date.now();
const items = [
  ["order-wins", "Example Rail Ltd – Wins ₹1,250 Cr order for 40 locomotives (synthetic test item)."],
  ["order-wins", "<img src=x onerror=alert(1)> must show as plain text"],
  ["acquisitions", "Example Foods – To acquire 51% stake in Sample Dairy for ₹310 Cr."],
  ["mergers-jvs", "Example Infra – Board approves demerger of EPC business; 1:10 entitlement."],
  ["fundraising", "Example Bank – Approves ₹700 Cr preferential issue at ₹220.53/share."],
  ["management-changes", "उदाहरण लिमिटेड – नए CEO नियुक्त।"],
  ["credit-ratings", "Example Networks – ICRA reaffirms A (Positive)."],
];
const base = {
  action: "publish", audience: E.AUDIENCE, document_sha256: "c".repeat(64), edition_date: E.istDate(now), key_id: keyId,
  items: items.map(([category, text], i) => ({ category, position: i + 1, text })), sequence: now - 5000, signed_at: E.istStamp(now - 5000),
};
const write = (name, text) => writeFileSync(join(dir, name), text);
const good = await E.signEdition(base, main.privateKey);
write("good.json", good + "\n");                                                    // trailing newline, as an editor might add
write("tampered.json", good.replace("40 locomotives", "90 locomotives"));
write("other-key.json", await E.signEdition(Object.assign({}, base, { key_id: otherId, sequence: now - 4000 }), other.privateKey));
write("withdraw.json", await E.signEdition({ action: "withdraw", audience: E.AUDIENCE, document_sha256: null, edition_date: base.edition_date, key_id: keyId, items: [], sequence: now - 3000, signed_at: E.istStamp(now - 3000) }, main.privateKey));
write("not-json.json", "hello");
console.log(JSON.stringify({ key_id: keyId, edition_date: base.edition_date, items: items.length }));
