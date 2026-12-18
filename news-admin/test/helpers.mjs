// Test helpers: synthetic .docx / .xlsx files built in memory (no real news is committed to the repository).
import { writeZip } from "../app/core/zip.mjs";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const para = (text, list) => '<w:p><w:pPr>' + (list ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : "") + '</w:pPr><w:r><w:t xml:space="preserve">' + esc(text) + "</w:t></w:r></w:p>";

/* blocks: [["h", "1. Order Wins / New Projects"], ["i", "Example Co - ..."], ["p", "plain paragraph"]] */
export function makeDocx(blocks, { macros = false } = {}) {
  const body = blocks.map(([k, t]) => para(t, k === "i")).join("");
  const files = [
    { name: "[Content_Types].xml", data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' },
    { name: "word/document.xml", data: '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + body + "</w:body></w:document>" },
  ];
  if (macros) files.push({ name: "word/vbaProject.bin", data: "x" });
  return writeZip(files);
}

/* rows: array of arrays of strings -> .xlsx (shared strings) */
export function makeXlsx(rows) {
  const strings = [], idx = new Map();
  const si = (s) => { if (!idx.has(s)) { idx.set(s, strings.length); strings.push(s); } return idx.get(s); };
  const col = (i) => String.fromCharCode(65 + i);
  const sheetRows = rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => '<c r="' + col(ci) + (ri + 1) + '" t="s"><v>' + si(v) + "</v></c>").join("") + "</row>").join("");
  return writeZip([
    { name: "[Content_Types].xml", data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: "xl/workbook.xml", data: '<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="News" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: "xl/_rels/workbook.xml.rels", data: '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: "xl/sharedStrings.xml", data: '<?xml version="1.0"?><sst>' + strings.map((s) => "<si><t>" + esc(s) + "</t></si>").join("") + "</sst>" },
    { name: "xl/worksheets/sheet1.xml", data: '<?xml version="1.0"?><worksheet><sheetData>' + sheetRows + "</sheetData></worksheet>" },
  ]);
}

export const SAMPLE_BLOCKS = [
  ["p", "Corporate Announcements \u2013 9 December 2026"],
  ["p", "Short, category-wise summary | Duplicate announcements consolidated"],
  ["h", "1. Order Wins / New Projects"],
  ["i", "Example Rail \u2013 Wins \u20b91,250 Cr order for 40 locomotives."],
  ["i", "Sample Power \u2013 Bags 300 MW solar EPC contract."],
  ["h", "2. Acquisition / Strategic Investment"],
  ["i", "Example Foods \u2013 To acquire 51% stake in Sample Dairy for \u20b9310 Cr."],
  ["h", "3. Merger / Demerger / JV"],
  ["i", "Example Infra \u2013 Board approves demerger of EPC business; 1:10 entitlement."],
  ["h", "4. Fundraising / OFS / Preferential Issue / Buyback"],
  ["i", "Example Bank \u2013 Approves \u20b9700 Cr preferential issue at \u20b9220.53/share."],
  ["h", "5. Management / Board Changes"],
  ["i", "\u0909\u0926\u093e\u0939\u0930\u0923 \u0932\u093f\u092e\u093f\u091f\u0947\u0921 \u2013 \u0928\u090f CEO \u0928\u093f\u092f\u0941\u0915\u094d\u0924\u0964"],
  ["h", "6. Credit Rating"],
  ["i", "Example Networks \u2013 ICRA reaffirms A (Positive)."],
  ["h", "7. Expansion / Capex"],
  ["i", "Example Cement \u2013 Commissions 2 MTPA grinding unit."],
  ["h", "8. Other News"],
  ["i", "Example Pharma \u2013 Receives USFDA EIR for Unit 2."],
];
