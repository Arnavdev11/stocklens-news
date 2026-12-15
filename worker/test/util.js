// Helpers for the Worker tests (run inside workerd). Signs synthetic editions with the per-run test key from vitest.config.js.
import { env } from "cloudflare:test";
import * as E from "../../shared/edition.js";

let keys = null;
async function key(which) {
  if (!keys) {
    const imp = (j) => crypto.subtle.importKey("jwk", JSON.parse(j), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    keys = { main: await imp(env.TEST_SIGNING_JWK), other: await imp(env.TEST_OTHER_JWK) };
  }
  return keys[which];
}
export const KEY_ID = () => env.TEST_KEY_ID;
export const day = (n, now = Date.now()) => E.istDate(now - n * 86400000);

export const ITEMS = [
  ["order-wins", "Coal India – Wins 975 MW solar + 2,540 MWh BESS project worth ₹8,000 Cr."],
  ["acquisitions", "Aditya Infotech – To acquire 30.66% stake in Taiwan's ThroughTek for up to NT$459.72 million."],
  ["mergers-jvs", "HFCL – Approves EPC business demerger into HFCL Connectivity Systems; 1:10 share entitlement."],
  ["fundraising", "DCB Bank – Approves ₹700 Cr preferential issue at ₹220.53/share to five insurers."],
  ["management-changes", "उदाहरण लिमिटेड – नए मुख्य कार्यकारी अधिकारी नियुक्त।"],
  ["credit-ratings", "E2E Networks – ICRA reaffirms A (Positive); total rated facilities ₹2,600 Cr."],
];
export function payload(over = {}, now = Date.now()) {
  return Object.assign({
    action: "publish", audience: E.AUDIENCE, document_sha256: "a".repeat(64), edition_date: E.istDate(now), key_id: env.TEST_KEY_ID,
    items: ITEMS.map(([category, text], i) => ({ category, position: i + 1, text })), sequence: 1, signed_at: E.istStamp(now - 60000),
  }, over);
}
export function withdrawal(over = {}, now = Date.now()) {
  return Object.assign({ action: "withdraw", audience: E.AUDIENCE, document_sha256: null, edition_date: E.istDate(now), key_id: env.TEST_KEY_ID, items: [], sequence: 2, signed_at: E.istStamp(now - 60000) }, over);
}
export async function signed(pl, which = "main") { return E.signEdition(pl, await key(which)); }

let ipCounter = 0;
export function post(text, headers = {}) {
  return new Request("https://submit.example/v1/editions", {
    method: "POST", body: text,
    headers: Object.assign({ "content-type": "application/json", "content-length": String(E.utf8(text).length), "cf-connecting-ip": "198.51.100." + (++ipCounter % 250) }, headers),
  });
}
export async function readFeed() {
  const obj = await env.FEED.get(env.FEED_OBJECT_KEY || "v1/feed.json");
  return obj ? { text: await obj.text(), etag: obj.etag, http: obj.httpMetadata, custom: obj.customMetadata } : null;
}
export async function trusted() { return E.importTrustedKeys(JSON.parse(env.TRUSTED_KEYS)); }

// This plugin version keeps storage for the whole test file, so every test starts from an explicit clean state.
import { runInDurableObject } from "cloudflare:test";
import { ledgerStub } from "../src/index.js";
export async function resetAll() {
  await runInDurableObject(ledgerStub(env), async (inst, state) => {
    for (const t of ["meta", "editions", "log", "quota", "staged"]) inst.sql.exec(`DELETE FROM ${t}`);
    await state.storage.deleteAlarm();
    inst.clock = () => Date.now();
    inst.chain = Promise.resolve();
  });
  const listed = await env.FEED.list();
  for (const o of listed.objects) await env.FEED.delete(o.key);
}
