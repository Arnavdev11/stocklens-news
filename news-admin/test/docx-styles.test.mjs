// DOCX list detection against REAL Word documents generated with python-docx (Word's default template and built-in styles):
// numbering set directly, inherited from "List Number" / "List Bullet", inherited through a custom style, switched off (numId 0),
// sub-levels, typed numbering, typed / styled / Word-numbered headings, unknown headings, held-back sections.
// Regenerate the fixtures with: python3 news-admin/test/fixtures/make_docx_fixtures.py
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { importDocx, parseStyles, parseNumbering } from "../app/core/docx.mjs";
import { readZip, readText } from "../app/core/zip.mjs";

const load = (n) => new Uint8Array(readFileSync(new URL("./fixtures/docx/" + n, import.meta.url)));
const D = "\u2013";

test("Word built-in List Number style (numbering inherited from the style) under Heading 1 headings", () => {
  const r = importDocx(load("list-number-style.docx"));
  assert.equal(r.title, "Corporate Announcements " + D + " 18 December 2026");
  assert.equal(r.suggested_date, "2026-12-18");
  assert.deepEqual(r.items.map((i) => [i.category, i.text]), [
    ["order-wins", "Alpha Rail " + D + " Wins \u20b91,250 Cr order for 40 locomotives."],
    ["order-wins", "Beta Power " + D + " Bags 300 MW solar EPC contract."],
    ["acquisitions", "Gamma Foods " + D + " To acquire 51% stake in Delta Dairy."],
    ["mergers-jvs", "Epsilon Infra " + D + " Board approves demerger of EPC business."],
    ["fundraising", "Zeta Bank " + D + " Approves \u20b9700 Cr preferential issue."],
    ["fundraising", "Kappa Finance " + D + " Raises \u20b9150 Cr via NCDs."],                         // List Bullet: also a Word list
    ["management-changes", "\u0909\u0926\u093e\u0939\u0930\u0923 \u0932\u093f\u092e\u093f\u091f\u0947\u0921 " + D + " \u0928\u090f CEO \u0928\u093f\u092f\u0941\u0915\u094d\u0924\u0964"],
    ["credit-ratings", "Eta Networks " + D + " ICRA reaffirms A (Positive)."],
  ]);
  assert.deepEqual(r.held_back.map((h) => [h.held_back, h.text]), [["expansion-capex", "Theta Cement " + D + " Commissions 2 MTPA grinding unit."], ["other", "Iota Pharma " + D + " Receives USFDA EIR for Unit 2."]]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.notes.filter((n) => /explanatory text/.test(n)).length, 1);                      // the note paragraph is ignored, not an item
  assert.deepEqual(r.items.map((i) => i.origin.list), ["decimal", "decimal", "decimal", "decimal", "decimal", "bullet", "decimal", "decimal"]);
});

test("typed bold numbered headings; List Number items; custom style based on List Number; numId 0; sub-level; typed numbering; unknown heading", () => {
  const r = importDocx(load("typed-headings-list-number.docx"));
  assert.deepEqual(r.items.map((i) => [i.category, i.text]), [
    ["order-wins", "Alpha Rail " + D + " Wins order (List Number)."],
    ["order-wins", "Beta Power " + D + " Bags contract (custom style based on List Number)."],
    ["credit-ratings", "Eta Networks " + D + " ICRA reaffirms A (Positive)."],
  ]);
  assert.deepEqual(r.held_back.map((h) => h.text), ["Theta Cement " + D + " New plant."]);
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0], /typed numbering, not Word list numbering.*Manual Ltd/);
  assert.match(r.problems[1], /Unknown heading "3\. Dividends".*NOT imported/);
  assert.ok(!r.items.some((i) => /Lambda|Manual|switched off|sub-level/.test(i.text)));          // never imported, never re-categorised
  assert.ok(r.notes.some((n) => /Sub-level list entry/.test(n)));
  assert.ok(r.notes.some((n) => /ignored \(explanatory text.*switched off/.test(n)));
});

test("headings numbered by Word itself (Heading 1 with list numbering) stay headings; unknown Heading 1 blocks its items", () => {
  const r = importDocx(load("numbered-headings.docx"));
  assert.deepEqual(r.items.map((i) => [i.category, i.text]), [["order-wins", "Alpha Rail " + D + " Wins order."], ["credit-ratings", "Eta Networks " + D + " Upgraded."]]);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /Unknown heading "Dividends"/);
});

test("numbering set directly on Normal paragraphs (the layout of the owner's sample) still works", () => {
  const r = importDocx(load("direct-numbering.docx"));
  assert.deepEqual(r.items.map((i) => [i.category, i.text]), [["order-wins", "Alpha Rail " + D + " Wins order."], ["fundraising", "Zeta Bank " + D + " QIP of \u20b9500 Cr."]]);
  assert.deepEqual(r.problems, []);
});

test("style and numbering resolution details", () => {
  const zip = readZip(load("typed-headings-list-number.docx"));
  const st = parseStyles(readText(zip, "word/styles.xml")), nb = parseNumbering(readText(zip, "word/numbering.xml"));
  const ln = st.byId.get("ListNumber");
  assert.equal(ln.name, "list number");
  assert.ok(ln.num && ln.num.numId && ln.num.numId !== "0");
  assert.equal(nb.get(ln.num.numId).get("0"), "decimal");
  assert.equal(st.byId.get("NewsItem").basedOn, "ListNumber");
  assert.equal(nb.get(st.byId.get("ListBullet") ? st.byId.get("ListBullet").num.numId : "x")?.get("0"), "bullet");
  // a style cycle (A based on B based on A) cannot hang the parser
  const cyc = parseStyles('<w:styles><w:style w:type="paragraph" w:styleId="A"><w:basedOn w:val="B"/></w:style><w:style w:type="paragraph" w:styleId="B"><w:basedOn w:val="A"/></w:style></w:styles>');
  assert.equal(cyc.byId.size, 2);
});
