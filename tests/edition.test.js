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

test("feed: window, order, one edition per date, every signature checked", async () => {
  const k = await makeKey();
  const day = (n) => E.istDate(NOW - n * 86400000);
  const envs = [];
  for (const [n, seq] of [[0, 10], [3, 7], [29, 3], [30, 2], [45, 1]]) {
    const p = publishPayload(k.keyId); p.edition_date = day(n); p.sequence = seq;
    envs.push(JSON.parse(await E.signEdition(p, k.privateKey)));
  }
  const feed = E.buildFeed(envs, NOW, { last_sequence: 10, feed_version: 4 });
  assert.deepEqual(feed.editions.map((e) => e.payload.edition_date), [day(0), day(3), day(29)]);     // 30 and 45 days old: out
  assert.equal(feed.as_of, E.istDate(NOW));
  const text = E.canonical(feed);
  assert.equal((await E.checkFeedText(text, k.trusted)).problems.length, 0);
  const bad = JSON.parse(text); bad.editions[1].payload.items[0].text = "Changed by someone else";
  assert.match((await E.checkFeedText(E.canonical(bad), k.trusted)).problems.join(" "), /edition 2: .*signature|payload_sha256/);
  const dup = JSON.parse(text); dup.editions.push(dup.editions[0]);
  assert.match((await E.checkFeedText(E.canonical(dup), k.trusted)).problems.join(" "), /two editions/);
  const hi = JSON.parse(text); hi.last_sequence = 5;
  assert.match((await E.checkFeedText(E.canonical(hi), k.trusted)).problems.join(" "), /above the feed/);
  assert.match((await E.checkFeedText("{}", k.trusted)).problems[0], /not a stocklens-news-feed/);
});

test("fast feed builder is byte-identical to canonical(buildFeed)", async () => {
  const k = await makeKey();
  const rows = [];
  for (const [n, seq] of [[-1, 12], [0, 10], [3, 7], [29, 3], [30, 2], [-2, 11]]) {
    const p = publishPayload(k.keyId); p.edition_date = E.istDate(NOW - n * 86400000); p.sequence = seq;
    const text = await E.signEdition(p, k.privateKey);
    rows.push({ edition_date: p.edition_date, sequence: seq, action: "publish", payload_sha256: JSON.parse(text).payload_sha256, envelope: text });
  }
  for (const now of [NOW, NOW + 86400000 * 2, NOW + 3600000 * 6]) {
    const info = { last_sequence: 12, feed_version: 9 };
    const slow = E.buildFeed(rows.map((r) => JSON.parse(r.envelope)), now, info);
    const fast = E.buildFeedText(rows, now, info);
    assert.equal(fast.text, E.canonical(slow));
    assert.equal(fast.contentId, E.feedContentId(slow));
  }
  assert.equal(E.buildFeedText([], NOW, { last_sequence: 0, feed_version: 0 }).text, E.canonical(E.buildFeed([], NOW, { last_sequence: 0, feed_version: 0 })));
});

test("categories are the six website categories, in order", () => {
  assert.deepEqual(E.CATEGORIES.map((c) => c.label), ["Order Wins", "Acquisitions", "Mergers & JVs", "Fundraising", "Management Changes", "Credit Ratings"]);
  assert.ok(Object.isFrozen(E.CATEGORIES) && Object.isFrozen(E.CATEGORIES[0]));
  assert.equal(E.categoryLabel("mergers-jvs"), "Mergers & JVs");
  assert.equal(E.categoryLabel("nope"), null);
});
