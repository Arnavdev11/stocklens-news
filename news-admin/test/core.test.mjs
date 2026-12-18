// News Admin core tests (Node 22, no dependencies). Run from the repository root:  node --test news-admin/test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const fs_exists = (u) => existsSync(u);
import { createHash } from "node:crypto";
import zlib from "node:zlib";
import * as P1 from "../../shared/edition.js";
import { readZip, writeZip, ZipError } from "../app/core/zip.mjs";
import { importDocx, dateFromTitle } from "../app/core/docx.mjs";
import { importSheet, parseCsv } from "../app/core/sheet.mjs";
import { importPaste } from "../app/core/paste.mjs";
import { classifyHeading } from "../app/core/categories.mjs";
import { rightsCheck, copiedRuns, RIGHTS } from "../app/core/rights.mjs";
import { documentSha256, textSourceHash, sha256Hex } from "../app/core/sources.mjs";
import * as V from "../app/core/vault.mjs";
import * as S from "../app/core/store.mjs";
import { makeDocx, makeXlsx, SAMPLE_BLOCKS } from "./helpers.mjs";

const PW = "correct horse battery staple 42";
const NOW = Date.UTC(2026, 11, 9, 13, 0, 0);       // 18:30 IST on 9 December 2026
const sha = (s) => createHash("sha256").update(s).digest("hex");

// ------------------------------------------------------------------------------------------------ input parsing
test("DOCX: six categories, exact wording, held-back sections, title date, subtitle ignored", () => {
  const r = importDocx(makeDocx(SAMPLE_BLOCKS));
  assert.equal(r.title, "Corporate Announcements \u2013 9 December 2026");
  assert.equal(r.suggested_date, "2026-12-09");
  assert.deepEqual(r.items.map((i) => i.category), ["order-wins", "order-wins", "acquisitions", "mergers-jvs", "fundraising", "management-changes", "credit-ratings"]);
  assert.equal(r.items[0].text, "Example Rail \u2013 Wins \u20b91,250 Cr order for 40 locomotives.");
  assert.equal(r.items[5].text, SAMPLE_BLOCKS[12][1]);                  // Hindi preserved byte for byte
  assert.deepEqual(r.held_back.map((h) => h.held_back), ["expansion-capex", "other"]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.items.some((i) => /Commissions|USFDA/.test(i.text)), false);   // held-back items never imported
});

test("DOCX: unknown headings and stray paragraphs are reported, never guessed", () => {
  const r = importDocx(makeDocx([["h", "1. Order Wins"], ["i", "A Ltd \u2013 order."], ["h", "2. Dividends"], ["i", "B Ltd \u2013 dividend."], ["p", "a loose remark"], ["h", "3. Credit Rating"], ["i", "C Ltd \u2013 rated."]]));
  assert.deepEqual(r.items.map((i) => i.text), ["A Ltd \u2013 order.", "C Ltd \u2013 rated."]);
  assert.match(r.problems.join(" "), /Unknown heading "2\. Dividends"/);
  assert.ok(!r.problems.join(" ").includes("a loose remark"));                         // explanatory text is not a problem ...
  assert.match(r.notes.join(" "), /ignored \(explanatory text, not a list item\): "a loose remark"/);   // ... it is noted and ignored
});

test("DOCX: hostile files refused (not docx, macros, zip bomb, encrypted, damaged)", () => {
  assert.ok(importDocx(new Uint8Array([1, 2, 3])).fatal);
  assert.match(importDocx(makeDocx(SAMPLE_BLOCKS, { macros: true })).problems[0], /macros/);
  const bomb = writeZip([{ name: "[Content_Types].xml", data: "x" }, { name: "word/document.xml", data: new Uint8Array(40 * 1024 * 1024) }]);
  assert.throws(() => readZip(bomb), ZipError);
  const enc = makeDocx(SAMPLE_BLOCKS); const e2 = new Uint8Array(enc); e2[6] |= 1;   // set "encrypted" flag in the local header
  const cd = Buffer.from(e2); const at = cd.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); cd[at + 8] |= 1;
  assert.throws(() => readZip(new Uint8Array(cd)), /encrypted/);
  assert.ok(importDocx(makeDocx(SAMPLE_BLOCKS).slice(0, 200)).fatal);
});

test("DOCX: the owner's real sample (only if present on this machine; not committed)", { skip: !existsSync("/mnt/user-data/uploads/bb05cc3c-Corporate_Announcements.docx") }, () => {
  const r = importDocx(new Uint8Array(readFileSync("/mnt/user-data/uploads/bb05cc3c-Corporate_Announcements.docx")));
  const n = (k) => r.items.filter((i) => i.category === k).length;
  assert.deepEqual([n("order-wins"), n("acquisitions"), n("mergers-jvs"), n("fundraising"), n("management-changes"), n("credit-ratings")], [9, 5, 7, 13, 10, 3]);
  assert.equal(r.suggested_date, "2026-12-09");
  assert.deepEqual(r.problems, []);
  for (const it of r.items) assert.deepEqual(P1.textProblems(it.text), [], it.text);
});

test("title dates", () => {
  assert.equal(dateFromTitle("Corporate Announcements \u2013 9 December 2026"), "2026-12-09");
  assert.equal(dateFromTitle("News 31 Feb 2026"), null);
  assert.equal(dateFromTitle("no date"), null);
});

test("spreadsheet: batch category overrides the Category column, with a note; held-back rows held back; NSE symbol optional", () => {
  const rows = [["Headline", "Company", "NSE Symbol", "Category", "Source", "Colour"],
    ["Example Rail \u2013 Wins order.", "", "EXRAIL", "Order Wins", "BSE filing 12345", "red"],
    ["Example Foods \u2013 Acquires dairy.", "Example Foods Ltd", "", "Acquisitions", "", ""],
    ["Example Cement \u2013 New plant.", "", "", "Expansion / Capex", "", ""],
    ["Example X \u2013 Something.", "", "bad symbol!", "Weird", "", ""],
    ["", "", "", "", "", ""]];
  for (const [kind, bytes] of [["xlsx", makeXlsx(rows)], ["csv", new TextEncoder().encode(rows.map((r) => r.map((c) => '"' + c.replace(/"/g, '""') + '"').join(",")).join("\r\n"))]]) {
    const r = importSheet(bytes, kind, "order-wins");
    assert.equal(r.items.length, 3, kind);
    assert.ok(r.items.every((i) => i.category === "order-wins"));
    assert.deepEqual(r.items[0].notes, []);                                       // same category: no note
    assert.match(r.items[1].notes[0], /file's Category says "Acquisitions"; the batch category "Order Wins" was used/);
    assert.match(r.items[2].notes[0], /not recognised/);
    assert.equal(r.held_back.length, 1);
    assert.equal(r.items[0].nse_symbol, "EXRAIL");
    assert.equal(r.items[1].nse_symbol, null);
    assert.match(r.notes.join(" "), /Ignored columns: "Colour"/);
  }
  assert.ok(importSheet(makeXlsx([["Nothing", "here"]]), "xlsx", "order-wins").fatal);
  assert.ok(importSheet(makeXlsx(rows), "xlsx", "expansion-capex").fatal);        // held-back category can't be a batch category
  assert.deepEqual(parseCsv('a,"b ""q"", c"\r\n1,2'), [["a", 'b "q", c'], ["1", "2"]]);
});

test("paste: one item per line, markers removed with a note, headings skipped, held-back sections held", () => {
  const r = importPaste("1. Alpha Ltd \u2013 Wins order.\r\n\r\n- Beta Ltd \u2013 Bags contract.\nOrder Wins\nExpansion / Capex\nGamma Ltd \u2013 New plant.\nCredit Rating\nDelta Ltd \u2013 Rated.", "order-wins");
  assert.deepEqual(r.items.map((i) => i.text), ["Alpha Ltd \u2013 Wins order.", "Beta Ltd \u2013 Bags contract.", "Delta Ltd \u2013 Rated."]);
  assert.match(r.items[0].notes[0], /marker "1\." removed/);
  assert.equal(r.held_back.length, 1);
  assert.ok(r.items.every((i) => i.category === "order-wins"));
});

test("no company-name extraction: headlines are kept exactly as received, company stays empty unless entered", () => {
  assert.equal(fs_exists(new URL("../app/core/company.mjs", import.meta.url)), false);
  const st = S.emptyState(NOW);
  const bytes = makeDocx(SAMPLE_BLOCKS);
  const { added } = S.addBatch(st, { kind: "docx", name: "x.docx", sha256: sha256Hex(bytes), editionDate: "2026-12-09", category: null, result: importDocx(bytes) });
  const items = added.map((i) => S.getItem(st, i));
  assert.deepEqual(items.map((i) => i.text), SAMPLE_BLOCKS.filter(([k]) => k === "i").slice(0, 7).map(([, t]) => t));
  assert.ok(items.every((i) => i.company === null && i.nse_symbol === null && !("company_auto" in i)));
  const v = S.itemView(st, items[0]);
  assert.ok(!("company_auto" in v));
  assert.ok(!v.warnings.some((w) => /company/i.test(w)));            // no prompts or warnings about a missing company
});

test("headings: six categories, held back, unknown", () => {
  assert.deepEqual(classifyHeading("1. Order Wins / New Projects"), { kind: "category", key: "order-wins" });
  assert.deepEqual(classifyHeading("Mergers & JVs"), { kind: "category", key: "mergers-jvs" });
  assert.deepEqual(classifyHeading("7. Expansion / Capex"), { kind: "held-back", key: "expansion-capex" });
  assert.deepEqual(classifyHeading("Other News"), { kind: "held-back", key: "other" });
  assert.equal(classifyHeading("Dividends").kind, "unknown");
});

// ------------------------------------------------------------------------------------------------ rights
test("rights: five statuses; needs-check and not-cleared block; licensed needs evidence; public-filing copy check", () => {
  assert.deepEqual([...RIGHTS], ["own-wording", "public-filing", "licensed", "needs-check", "not-cleared"]);
  const base = { text: "Example Ltd \u2013 wins a large order from the state utility for transformers.", source_ref: null, source_excerpt: null, licence_evidence: null };
  assert.equal(rightsCheck({ ...base, rights: "own-wording" }).blocks.length, 0);
  assert.match(rightsCheck({ ...base, rights: "needs-check" }).blocks[0], /needs-check/);
  assert.match(rightsCheck({ ...base, rights: "not-cleared" }).blocks[0], /not-cleared/);
  assert.match(rightsCheck({ ...base, rights: "licensed" }).blocks[0], /licence or permission evidence/);
  assert.equal(rightsCheck({ ...base, rights: "licensed", licence_evidence: "Email permission from X, 1 Dec 2026" }).blocks.length, 0);
  const pf = rightsCheck({ ...base, rights: "public-filing" });
  assert.equal(pf.blocks.length, 0);
  assert.match(pf.warnings.join(" "), /not permission to republish/);
  const copied = rightsCheck({ ...base, rights: "public-filing", source_excerpt: "The company wins a large order from the state utility for transformers worth crores." });
  assert.match(copied.blocks[0], /copies 8\+ consecutive words/);
  assert.deepEqual(copiedRuns("one two three", "one two three"), []);
});

// ------------------------------------------------------------------------------------------------ document_sha256
test("document_sha256: single DOCX = file hash; otherwise the documented canonical list", () => {
  const d = sha("docx-bytes"), x = sha("xlsx-bytes"), t = textSourceHash("Alpha\r\nBeta\rGamma");
  assert.equal(t, sha("Alpha\nBeta\nGamma"));
  assert.equal(documentSha256([{ kind: "docx", sha256: d }, { kind: "docx", sha256: d }]), d);
  const mixed = documentSha256([{ kind: "text", sha256: t }, { kind: "docx", sha256: d }, { kind: "xlsx", sha256: x }, { kind: "docx", sha256: d }]);
  assert.equal(mixed, sha("stocklens-news-sources/v1\ndocx:" + d + "\ntext:" + t + "\nxlsx:" + x + "\n"));
  assert.equal(documentSha256([{ kind: "xlsx", sha256: x }, { kind: "docx", sha256: d }]), documentSha256([{ kind: "docx", sha256: d }, { kind: "xlsx", sha256: x }]));   // order-independent
  assert.equal(documentSha256([{ kind: "csv", sha256: x }]), sha("stocklens-news-sources/v1\ncsv:" + x + "\n"));             // a single non-docx source uses the list
  // fixed vector (documented in docs/ALGORITHMS.md)
  assert.equal(documentSha256([{ kind: "docx", sha256: "a".repeat(64) }, { kind: "text", sha256: "b".repeat(64) }]), sha("stocklens-news-sources/v1\ndocx:" + "a".repeat(64) + "\ntext:" + "b".repeat(64) + "\n"));
  assert.throws(() => documentSha256([]));
  assert.throws(() => documentSha256([{ kind: "pdf", sha256: d }]));
});

// ------------------------------------------------------------------------------------------------ vault
test("vault: create, seal, open; wrong password and tampering refused; nothing readable in the file", async () => {
  const key = await V.createKey(PW);
  const st = S.emptyState(NOW);
  st.log.push({ at: "x", event: "secret-marker-in-state" });
  const text = await V.seal(key, st, NOW);
  assert.doesNotMatch(text, /secret-marker/);
  const back = await V.openDoc(text, PW);
  assert.deepEqual(back.state, st);
  await assert.rejects(V.openDoc(text, PW + "x"), /wrong password/);
  const doc = JSON.parse(text);
  const flip = (s) => s.slice(0, 10) + (s[10] === "A" ? "B" : "A") + s.slice(11);
  await assert.rejects(V.openDoc(JSON.stringify({ ...doc, data: { ...doc.data, ciphertext: flip(doc.data.ciphertext) } }), PW), /wrong password or damaged/);
  await assert.rejects(V.openDoc(JSON.stringify({ ...doc, created_at: "2026-12-10T00:00:00+05:30" }), PW), /wrong password or damaged/);      // header is authenticated
  await assert.rejects(V.openDoc(JSON.stringify({ ...doc, kdf: { ...doc.kdf, iterations: 1000 } }), PW), /unsupported key settings/);
  await assert.rejects(V.openDoc(JSON.stringify({ ...doc, extra: 1 }), PW), /unsupported or damaged/);
  assert.match(V.passwordProblems("short")[0], /at least 12/);
  assert.match(V.passwordProblems("aaaaaaaaaaaaaaaa")[0], /variety/);
});

test("vault: decompression bomb inside a validly encrypted vault is refused", async () => {
  const key = await V.createKey(PW);
  const big = zlib.gzipSync(Buffer.alloc(V.V.MAX_PLAIN + 1024));
  const h = JSON.parse(await V.seal(key, S.emptyState(NOW), NOW));
  // re-encrypt a bomb with the same key and header
  const aadText = JSON.stringify({ created_at: h.created_at, format: h.format, kdf: { hash: h.kdf.hash, iterations: h.kdf.iterations, name: h.kdf.name, salt: h.kdf.salt }, key: { iv: h.key.iv, wrapped: h.key.wrapped }, version: h.version });
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadText) }, key.dataKey, big));
  await assert.rejects(V.openDoc(JSON.stringify({ ...h, data: { iv: V.b64(iv), ciphertext: V.b64(ct) } }), PW), /too large/);
});

test("vault: password change re-keys (new data key), keeps the data and the signing key; old password refused on the new file", async () => {
  const key = await V.createKey(PW);
  const st = S.emptyState(NOW);
  const made = await V.createSigningKey(key, NOW); S.setSigningKey(st, made.record);
  const text = await V.seal(key, st, NOW);
  const r = await V.changePassword(text, PW, "a different long passphrase 9", "a different long passphrase 9", NOW);
  const text2 = r.text;
  await assert.rejects(V.openDoc(text2, PW), /wrong password/);
  const back = await V.openDoc(text2, "a different long passphrase 9");
  const signer = await V.unlockSigningKey(back.key, back.state.signing.current);
  assert.equal(signer.keyId, made.record.key_id);
  assert.equal(r.signer.keyId, made.record.key_id);
  assert.notEqual(JSON.parse(text2).key.wrapped, JSON.parse(text).key.wrapped);                    // a different wrapped data key ...
  assert.notEqual(JSON.parse(text2).kdf.salt, JSON.parse(text).kdf.salt);                          // ... under a new salt
  assert.notEqual(back.state.signing.current.wrapped_private, made.record.wrapped_private);         // signing key re-wrapped
  await assert.rejects(V.unlockSigningKey(key, back.state.signing.current), /could not be unlocked/); // old data key cannot unwrap it
  await assert.rejects(V.changePassword(text, "wrong password here", "x".repeat(20) + "abcde", "x".repeat(20) + "abcde"), /wrong password/);
  await assert.rejects(V.changePassword(text, PW, "abc", "abc"), /at least 12/);
});

test("signing key: wrapped, never extractable, never in plaintext in the state; self-test; damaged record refused", async () => {
  const key = await V.createKey(PW);
  const { record, signer } = await V.createSigningKey(key, NOW);
  assert.equal(signer.privateKey.extractable, false);
  assert.deepEqual(signer.privateKey.usages, ["sign"]);
  await assert.rejects(globalThis.crypto.subtle.exportKey("pkcs8", signer.privateKey));
  await assert.rejects(globalThis.crypto.subtle.exportKey("jwk", signer.privateKey));
  assert.equal(Object.keys(record).sort().join(","), V.G.KEYS.slice().sort().join(","));
  assert.ok(!("d" in record) && !/PRIVATE/.test(JSON.stringify(record)));
  const other = await V.createKey(PW);
  await assert.rejects(V.unlockSigningKey(other, record), /could not be unlocked/);          // bound to this vault's data key
  await assert.rejects(V.unlockSigningKey(key, { ...record, public_key: (await V.createSigningKey(key, NOW)).record.public_key }), /could not be unlocked|does not match/);
});

test("key rotation: new key signs, old public key kept as retired (no private part), sequences keep increasing", async () => {
  const key = await V.createKey(PW);
  const st = S.emptyState(NOW);
  const a = await V.createSigningKey(key, NOW); S.setSigningKey(st, a.record);
  st.last_sequence = 5000; st.signing.current.last_sequence = 5000;
  const b = await V.createSigningKey(key, NOW); S.setSigningKey(st, b.record);
  assert.equal(st.signing.current.key_id, b.record.key_id);
  assert.equal(st.signing.retired.length, 1);
  assert.equal(st.signing.retired[0].key_id, a.record.key_id);
  assert.ok(!("wrapped_private" in st.signing.retired[0]));
  assert.ok(S.nextSequence(st, 1) > 5000);
  assert.deepEqual(S.trustedKeys(st), [{ key_id: b.record.key_id, public_key: b.record.public_key }]);
  S.checkState(st);
});

test("web vault migration: the existing News Admin vault's signing key works unchanged (fixture made by the web app)", async () => {
  const text = readFileSync(new URL("./fixtures/web-vault-v1.txt", import.meta.url), "utf8");
  await assert.rejects(V.openDoc(text, "fixture-password-for-tests-only"), /web News Admin vault/);
  const web = await V.openDoc(text, "fixture-password-for-tests-only", V.V.WEB_FORMAT);
  const rec = web.state.signing;
  const signer = await V.unlockSigningKey(web.key, rec);
  assert.equal(signer.keyId, "k_a9c01a956cfd0deb");
  const st = S.emptyState(NOW); S.setSigningKey(st, { ...rec });
  assert.equal(st.last_sequence, 1764568800000);                                            // the web key's sequence carries over
  const desk = await V.seal(web.key, st, NOW);                                              // same password-wrapped data key
  const back = await V.openDoc(desk, "fixture-password-for-tests-only");
  const s2 = await V.unlockSigningKey(back.key, back.state.signing.current);
  assert.equal(s2.keyId, "k_a9c01a956cfd0deb");
});

// ------------------------------------------------------------------------------------------------ the whole flow, checked by Phase 1's own code
async function vaultWithKey() {
  const key = await V.createKey(PW), st = S.emptyState(NOW);
  const { record, signer } = await V.createSigningKey(key, NOW); S.setSigningKey(st, record);
  return { key, st, signer };
}
function importSample(st, date = "2026-12-09") {
  const bytes = makeDocx(SAMPLE_BLOCKS);
  return S.addBatch(st, { kind: "docx", name: "sample.docx", sha256: sha256Hex(bytes), editionDate: date, category: null, result: importDocx(bytes) });
}

test("flow: import -> review gates -> approve -> sign -> Phase 1 accepts the edition", async () => {
  const { st, signer } = await vaultWithKey();
  const { added, batch } = importSample(st);
  assert.equal(added.length, 7);
  assert.equal(batch.counts.held_back, 2);
  const items = added.map((i) => S.getItem(st, i));
  assert.ok(items.every((i) => i.rights === "needs-check" && i.status === "draft"));
  assert.equal(items[0].company, null);                                                   // never extracted
  assert.throws(() => S.approve(st, items[0].id), /needs-check/);                       // default rights block approval
  S.updateItem(st, items[0].id, { rights: "not-cleared" });
  assert.throws(() => S.approve(st, items[0].id), /not-cleared/);
  S.updateItem(st, items[1].id, { rights: "licensed" });
  assert.throws(() => S.approve(st, items[1].id), /evidence/);
  S.updateItem(st, items[1].id, { licence_evidence: "Written permission from Sample Power IR, 8 Dec 2026" });
  S.approve(st, items[1].id);
  for (const it of items.slice(2)) { S.updateItem(st, it.id, { rights: it === items[2] ? "public-filing" : "own-wording", company: null, nse_symbol: null, source_ref: null }); S.approve(st, it.id); }
  // company, NSE symbol and source reference are all optional
  const prep = S.preparePublish(st, "2026-12-09", NOW);
  assert.deepEqual(prep.problems, []);
  assert.equal(prep.payload.items.length, 6);                                             // the not-cleared item is excluded
  assert.deepEqual(prep.payload.items.map((i) => i.position), [1, 2, 3, 4, 5, 6]);
  assert.equal(prep.document_sha256, sha256Hex(makeDocx(SAMPLE_BLOCKS)));                 // single DOCX source
  const text = await S.signEdition(st, signer, prep.payload, prep.items, NOW);
  const trusted = await P1.importTrustedKeys(S.trustedKeys(st));
  const chk = await P1.checkEditionText(text, trusted, NOW);
  assert.equal(chk.stage, "ok", chk.problems.join(" "));
  assert.equal(chk.envelope.payload.items[0].text, "Sample Power \u2013 Bags 300 MW solar EPC contract.");
  assert.equal(st.editions.length, 1);
  assert.equal(st.last_sequence, chk.envelope.payload.sequence);
  // correction: sign again for the same date -> higher sequence, warning shown
  S.unapprove(st, items[1].id); S.reject(st, items[1].id);
  const prep2 = S.preparePublish(st, "2026-12-09", NOW + 1000);
  assert.match(prep2.warnings[0], /REPLACE/);
  const text2 = await S.signEdition(st, signer, prep2.payload, prep2.items, NOW + 1000);
  const env2 = JSON.parse(text2);
  assert.ok(env2.payload.sequence > chk.envelope.payload.sequence);
  // withdrawal
  const w = S.prepareWithdraw(st, "2026-12-09", NOW + 2000);
  const wt = await S.signEdition(st, signer, w.payload, [], NOW + 2000);
  assert.equal((await P1.checkEditionText(wt, trusted, NOW + 2000)).stage, "ok");
  assert.match(S.prepareWithdraw(st, "2026-12-01", NOW).problems[0], /Nothing has been signed/);
  S.checkState(st);
});

test("flow: duplicates block approval on the same date; mixed sources use the list hash", async () => {
  const { st } = await vaultWithKey();
  const a = importSample(st).added;
  const pasted = "Example Rail \u2013 Wins \u20b91,250 Cr order for 40 locomotives.\nNew Co \u2013 Fresh news item.";
  const b = S.addBatch(st, { kind: "text", name: "pasted", sha256: textSourceHash(pasted), editionDate: "2026-12-09", category: "order-wins", result: importPaste(pasted, "order-wins") }).added;
  for (const i of [...a, ...b]) S.updateItem(st, i, { rights: "own-wording" });
  assert.throws(() => S.approve(st, a[0]), /Exact duplicate/);             // both copies are blocked ...
  assert.throws(() => S.approve(st, b[0]), /Exact duplicate/);
  S.reject(st, b[0]);                                                      // ... until one is rejected
  S.approve(st, a[0]);
  S.approve(st, b[1]);
  const prep = S.preparePublish(st, "2026-12-09", NOW);
  assert.equal(prep.document_sha256, documentSha256([{ kind: "docx", sha256: sha256Hex(makeDocx(SAMPLE_BLOCKS)) }, { kind: "text", sha256: textSourceHash(pasted) }]));
});

test("flow: approval re-checked at signing; text rules from Phase 1; company and NSE symbol optional and never refused", async () => {
  const { st } = await vaultWithKey();
  const [id1] = importSample(st).added;
  S.updateItem(st, id1, { rights: "own-wording" });
  S.approve(st, id1);
  st.items.find((x) => x.id === id1).rights = "needs-check";                               // tampered after approval
  assert.match(S.preparePublish(st, "2026-12-09", NOW).problems.join(" "), /needs-check/);
  assert.throws(() => S.updateItem(st, id1, { text: "x" }), /Un-approve/);
  S.unapprove(st, id1);
  S.updateItem(st, id1, { nse_symbol: "anything goes!", company: "  Any Name, as typed  ", text: "Example Rail \u2013 edited wording." });   // never an error
  assert.equal(S.getItem(st, id1).nse_symbol, "anything goes!");                         // kept as entered (trimmed only)
  assert.equal(S.getItem(st, id1).company, "Any Name, as typed");
  S.updateItem(st, id1, { nse_symbol: "x".repeat(100), company: "a\u0007b" });             // over-long / control chars: cleaned with a note, not refused
  assert.equal(S.getItem(st, id1).nse_symbol.length, 60);
  assert.equal(S.getItem(st, id1).company, "ab");
  assert.match(S.getItem(st, id1).notes.join(" "), /shortened/);
  assert.throws(() => S.updateItem(st, id1, { text: "bad\u0007text" }), /control characters/);
});

test("old edition dates are refused at signing (Phase 1 time rules)", async () => {
  const { st } = await vaultWithKey();
  const [id1] = importSample(st, "2026-10-01").added;
  S.updateItem(st, id1, { rights: "own-wording" }); S.approve(st, id1);
  assert.match(S.preparePublish(st, "2026-10-01", NOW).problems.join(" "), /window|older|30/);
});
