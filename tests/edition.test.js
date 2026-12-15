// node --test tests/   - the shared edition format: canonical JSON, structure, text rules, keys, signatures, time rules, feed.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../shared/edition.js";
import { makeKey, publishPayload, withdrawPayload, NOW } from "./helpers.js";

test("canonical JSON matches the News Admin rules", () => {
  assert.equal(E.canonical({ b: 1, a: [true, null, "x"], c: { z: "₹", y: "हिंदी" } }), '{"a":[true,null,"x"],"b":1,"c":{"y":"हिंदी","z":"₹"}}');
  assert.equal(E.canonical("Titan received a new order worth ₹500 crore."), '"Titan received a new order worth ₹500 crore."');
  assert.equal(E.canonical('quote " and \\ slash'), '"quote \\" and \\\\ slash"');
  for (const bad of [1.5, NaN, Infinity, 2 ** 53, undefined, () => 1, new Date(0), Object.create(null)]) assert.throws(() => E.canonical(bad));
});

test("IST dates and stamps", () => {
  assert.equal(E.istStamp(Date.UTC(2026, 11, 9, 13, 0, 0)), "2026-12-09T18:30:00+05:30");
  assert.equal(E.istDate(Date.UTC(2026, 11, 9, 18, 30)), "2026-12-10");   // 00:00 IST next day
  assert.equal(E.stampMs("2026-12-09T18:30:00+05:30"), Date.UTC(2026, 11, 9, 13, 0, 0));
  for (const s of ["2026-02-30T10:00:00+05:30", "2026-12-09T24:00:00+05:30", "2026-12-09T10:00:00Z", "2026-12-09 10:00:00+05:30"]) assert.ok(Number.isNaN(E.stampMs(s)), s);
  assert.equal(E.windowStart("2026-12-30"), "2026-12-01");
  assert.equal(E.windowStart("2026-03-01"), "2026-01-31");
});

test("item text is preserved exactly and only unsafe characters are refused", () => {
  for (const ok of ["Coal India – Wins 975 MW solar + 2,540 MWh BESS project worth ₹8,000 Cr.", "Aditya Infotech – To acquire 30.66% stake in Taiwan's ThroughTek.",
    "टाटा मोटर्स – ₹1,200 करोड़ का ऑर्डर मिला।", "ICICI Lombard – AM Best upgrades rating to A-; outlook stable.", "<script>alert(1)</script>", "a\u200Db"]) assert.deepEqual(E.textProblems(ok), [], ok);
  for (const [bad, why] of [["", "empty"], [" lead", "space"], ["trail ", "space"], ["a\tb", "control"], ["a\nb", "control"], ["a\u2028b", "control"],
    ["a\u202Eb", "bidirectional"], ["a\uFEFFb", "BOM"], ["a\uD800b", "unpaired"], ["x".repeat(1001), "longer"]]) {
    assert.ok(E.textProblems(bad).join(" ").includes(why), JSON.stringify(bad));
  }
  assert.deepEqual(E.textProblems("₹".repeat(1000)), []);   // counted in characters, not bytes
});

test("a signed edition verifies; every tamper is refused", async () => {
  const k = await makeKey();
  const text = await E.signEdition(publishPayload(k.keyId), k.privateKey);
  const ok = await E.checkEditionText(text, k.trusted, NOW);
  assert.equal(ok.stage, "ok", ok.problems.join("; "));
  assert.equal(ok.envelope.payload.items[0].text, "Coal India – Wins 975 MW solar + 2,540 MWh BESS project worth ₹8,000 Cr.");
  const env = JSON.parse(text);
  const mutate = async (fn) => { const e = JSON.parse(text); fn(e); return E.checkEditionText(E.canonical(e), k.trusted, NOW); };
  assert.equal((await mutate((e) => { e.payload.items[0].text += "!"; })).stage, "signature");                      // changed wording
  assert.equal((await mutate((e) => { e.payload.items[0].category = "fundraising"; })).stage, "signature");         // moved category
  assert.equal((await mutate((e) => { e.payload.sequence += 1; })).stage, "signature");                             // changed sequence
  assert.equal((await mutate((e) => { e.payload_sha256 = "0".repeat(64); })).stage, "signature");
  assert.equal((await mutate((e) => { e.signature = env.signature.replace(/^./, (c) => (c === "A" ? "B" : "A")); })).stage, "signature");
  assert.equal((await mutate((e) => { e.extra = 1; })).stage, "structure");
  assert.equal((await mutate((e) => { e.payload.items[0].note = "private"; })).stage, "structure");               // no private fields can ride along
  const other = await makeKey();
  assert.deepEqual((await E.checkEditionText(text, other.trusted, NOW)).problems, ["key_id: " + k.keyId + " is not a trusted signing key"]);
  // a different key that claims the trusted key's id
  const forged = await E.signEdition(publishPayload(k.keyId), other.privateKey);
  assert.equal((await E.checkEditionText(forged, k.trusted, NOW)).stage, "signature");
});

test("only the exact canonical text is accepted", async () => {
  const k = await makeKey();
  const text = await E.signEdition(publishPayload(k.keyId), k.privateKey);
  for (const variant of [text + "\n", " " + text, JSON.stringify(JSON.parse(text), null, 1), text.replace('"format"', '"format":"x","format"')]) {
    assert.equal((await E.checkEditionText(variant, k.trusted, NOW)).stage, "structure");
  }
  assert.match(E.parseEnvelopeText("x".repeat(E.MAX_ENVELOPE_BYTES + 1)).problems[0], /too large/);
  assert.match(E.parseEnvelopeText("{").problems[0], /not valid JSON/);
  assert.match(E.parseEnvelopeText("1.5").problems[0], /not canonical/);
});

test("structure rules", async () => {
  const k = await makeKey();
  const check = (pl) => E.structureProblems({ format: E.FORMAT, version: 1, payload: pl, payload_sha256: "a".repeat(64), signature: "A".repeat(86) + "==" });
  assert.deepEqual(check(publishPayload(k.keyId)), []);
  assert.deepEqual(check(withdrawPayload(k.keyId)), []);
  const cases = [
    [(p) => { p.items = []; }, "at least one item"], [(p) => { p.items[1].position = 5; }, "position must be 2"], [(p) => { p.items[0].category = "rumours"; }, "unknown category"],
    [(p) => { p.audience = "example.com"; }, "audience"], [(p) => { p.key_id = "k_XYZ"; }, "key_id"], [(p) => { p.sequence = 0; }, "sequence"], [(p) => { p.sequence = 1.5; }, "sequence"],
    [(p) => { p.edition_date = "2026-02-30"; }, "edition_date"], [(p) => { p.signed_at = "yesterday"; }, "signed_at"], [(p) => { p.action = "delete"; }, "action"],
    [(p) => { p.document_sha256 = null; }, "document_sha256"], [(p) => { p.items = Array.from({ length: 201 }, (_, i) => ({ category: "order-wins", position: i + 1, text: "x" + i })); }, "at most 200"],
  ];
  for (const [fn, why] of cases) { const p = publishPayload(k.keyId); fn(p); assert.ok(check(p).join(" ").includes(why), why + ": " + check(p).join(" ")); }
  const w = withdrawPayload(k.keyId); w.items = publishPayload(k.keyId).items;
  assert.ok(check(w).join(" ").includes("withdrawal has no items"));
  const w2 = withdrawPayload(k.keyId); w2.document_sha256 = "a".repeat(64);
  assert.ok(check(w2).join(" ").includes("null for a withdrawal"));
});

test("time rules", async () => {
  const k = await makeKey();
  const at = (fn) => { const p = publishPayload(k.keyId); fn(p); return E.timeProblems(p, NOW).join(" "); };
  assert.equal(at(() => {}), "");
  assert.match(at((p) => { p.signed_at = E.istStamp(NOW + 11 * 60000); }), /future/);
  assert.match(at((p) => { p.signed_at = E.istStamp(NOW - 73 * 3600000); }), /72 hours/);
  assert.match(at((p) => { p.edition_date = E.istDate(NOW + 2 * 86400000); }), /day ahead/);
  assert.equal(at((p) => { p.edition_date = E.istDate(NOW + 86400000); }), "");
  assert.equal(at((p) => { p.edition_date = E.istDate(NOW - 29 * 86400000); }), "");
  assert.match(at((p) => { p.edition_date = E.istDate(NOW - 30 * 86400000); }), /window/);
});

test("trusted key list is checked strictly", async () => {
  const k = await makeKey();
  await assert.rejects(E.importTrustedKeys([{ key_id: "k_0000000000000000", public_key: k.publicKey }]), /does not match/);
  await assert.rejects(E.importTrustedKeys([{ key_id: k.keyId, public_key: k.publicKey }, { key_id: k.keyId, public_key: k.publicKey }]), /twice/);
  await assert.rejects(E.importTrustedKeys([{ key_id: k.keyId, public_key: "AAAA" }]), /P-256/);
  await assert.rejects(E.importTrustedKeys([{ key_id: k.keyId, public_key: k.publicKey, extra: 1 }]), /exactly/);
  await assert.rejects(E.importTrustedKeys({}), /list/);
  assert.equal((await E.importTrustedKeys([])).size, 0);
});

test("feed: index window and order; every edition file checked against its entry and signature", async () => {
  const k = await makeKey();
  const day = (n) => E.istDate(NOW - n * 86400000);
  const files = new Map(), rows = [];
  for (const [n, seq] of [[-1, 11], [0, 10], [3, 7], [29, 3], [30, 2], [45, 1]]) {
    const p = publishPayload(k.keyId); p.edition_date = day(n); p.sequence = seq;
    const text = await E.signEdition(p, k.privateKey), sha = JSON.parse(text).payload_sha256;
    files.set(E.editionPath(sha), text);
    rows.push({ edition_date: p.edition_date, sequence: seq, payload_sha256: sha, action: "publish" });
  }
  const feed = E.buildFeed(rows, NOW, { last_sequence: 11, feed_version: 4 });
  assert.deepEqual(feed.editions.map((e) => e.edition_date), [day(-1), day(0), day(3), day(29)]);   // 30 and 45 days old: out
  assert.equal(feed.as_of, E.istDate(NOW));
  assert.equal(E.buildFeed(rows, NOW + 2 * 86400000, { last_sequence: 11, feed_version: 5 }).editions.length, 3);   // day(29) left the window
  const text = E.canonical(feed), read = async (path) => files.get(path) ?? null;
  const ok = await E.checkFeed(text, read, k.trusted);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.editions.length, 4);
  assert.equal(ok.editions[1].payload.items[0].text, publishPayload(k.keyId).items[0].text);

  // an edition file changed by someone else
  const path = feed.editions[1].path, orig = files.get(path);
  files.set(path, orig.replace(/"text":"[^"]*"/, '"text":"Changed by someone else"'));
  assert.match((await E.checkFeed(text, read, k.trusted)).problems.join(" "), /payload_sha256|signature/);
  // an entry pointing at a different (validly signed) edition
  files.set(path, files.get(feed.editions[2].path));
  assert.match((await E.checkFeed(text, read, k.trusted)).problems.join(" "), /does not match its feed entry|not a valid|payload_sha256/);
  files.set(path, orig);
  // missing file, untrusted key, malformed index
  files.delete(feed.editions[0].path);
  assert.match((await E.checkFeed(text, read, k.trusted)).problems.join(" "), /missing/);
  const other = await makeKey();
  assert.ok((await E.checkFeed(text, read, other.trusted)).problems.length > 0);
  const dup = JSON.parse(text); dup.editions.push(dup.editions[0]);
  assert.match(E.checkFeedIndexText(E.canonical(dup)).problems[0], /two editions/);
  const hi = JSON.parse(text); hi.last_sequence = 5;
  assert.match(E.checkFeedIndexText(E.canonical(hi)).problems[0], /above the feed/);
  const badPath = JSON.parse(text); badPath.editions[0].path = "v1/editions/../../x.json";
  assert.match(E.checkFeedIndexText(E.canonical(badPath)).problems[0], /malformed/);
  assert.match(E.checkFeedIndexText("{}").problems[0], /not a stocklens-news-feed/);
  assert.match(E.checkFeedIndexText("<html>").problems[0], /not valid JSON/);
});

test("BLAKE3 and the Pages asset hash", async () => {
  const { blake3Hex, pagesAssetHash } = await import("../shared/blake3.js");
  const { createBLAKE3 } = await import("hash-wasm");                 // the library Wrangler uses
  const ref = await createBLAKE3();
  assert.equal(blake3Hex(new Uint8Array(0)), "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
  for (const n of [1, 63, 64, 65, 1023, 1024, 1025, 2048, 3073, 4096, 5121, 8193, 31744, 65537, 200000]) {
    const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = i % 251;
    assert.equal(blake3Hex(b), ref.init().update(b).digest("hex"), "length " + n);
  }
  const content = E.utf8('{"x":"\u20b9"}');
  const b64 = Buffer.from(content).toString("base64");
  assert.equal(pagesAssetHash(content, "json"), ref.init().update(b64).update("json").digest("hex").slice(0, 32));
});

test("categories are the six website categories, in order", () => {
  assert.deepEqual(E.CATEGORIES.map((c) => c.label), ["Order Wins", "Acquisitions", "Mergers & JVs", "Fundraising", "Management Changes", "Credit Ratings"]);
  assert.ok(Object.isFrozen(E.CATEGORIES) && Object.isFrozen(E.CATEGORIES[0]));
  assert.equal(E.categoryLabel("mergers-jvs"), "Mergers & JVs");
  assert.equal(E.categoryLabel("nope"), null);
});
