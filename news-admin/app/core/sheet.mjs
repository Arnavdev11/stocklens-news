// Spreadsheet import (.csv or .xlsx, first sheet). Untrusted input; cells are read as plain text.
//
// Columns are found by their header (first non-empty row), case-insensitive:
//   item text   Headline | News | Text | Summary | Announcement | Item        (required)
//   company     Company | Company Name                                         (optional; extracted from the headline if absent)
//   NSE symbol  NSE Symbol | Symbol | NSE | Ticker                             (optional; never required)
//   category    Category                                                       (optional; see below)
//   source      Source | Source Reference | Source Ref | Reference | Link | URL (optional)
//   date        Date | Edition Date                                            (optional; informational, reported if it differs)
// Other columns are ignored (reported once).
//
// CATEGORY: the category chosen for the import batch is used for every row and OVERRIDES the file's Category column. When the
// column says something different, the row gets a visible note. Rows whose Category column names a HELD-BACK category
// ("Expansion / Capex", "Other") are held back, not imported - the override never moves them into one of the six.
import { readZip, readText, ZipError } from "./zip.mjs";
import { xmlText } from "./docx.mjs";
import { classifyHeading, isCategory, labelOf } from "./categories.mjs";

const HEADERS = {
  text: ["headline", "news", "text", "summary", "announcement", "item", "news item"],
  company: ["company", "company name"],
  symbol: ["nse symbol", "symbol", "nse", "ticker", "nse code"],
  category: ["category"],
  source: ["source", "source reference", "source ref", "reference", "link", "url", "source url"],
  date: ["date", "edition date"],
};
export const MAX_ROWS = 2000;

/* RFC 4180 CSV -> rows (arrays of strings) */
export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = []; let row = [], field = "", q = false, i = 0;
  while (i < text.length) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field === "") { q = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r" || c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i += c === "\r" && text[i + 1] === "\n" ? 2 : 1; if (rows.length > MAX_ROWS + 1) break; continue; }
    field += c; i++;
  }
  if (q) throw new Error("the CSV file has an unclosed quote");
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function colIndex(ref) { const m = /^([A-Z]{1,3})\d+$/.exec(ref || ""); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
function textOf(fragment) { let s = ""; const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g; let m; while ((m = re.exec(fragment))) s += xmlText(m[1]); return s; }

/* .xlsx bytes -> rows of the first worksheet */
export function parseXlsx(bytes) {
  const zip = readZip(bytes);
  if (zip.has("xl/vbaProject.bin")) throw new Error("workbooks with macros are not accepted");
  const wb = readText(zip, "xl/workbook.xml");
  if (!wb) throw new Error("not an Excel (.xlsx) workbook");
  const first = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wb) || /<sheet\b[^>]*\bid="([^"]+)"/.exec(wb);
  if (!first) throw new Error("the workbook has no worksheet");
  const rels = readText(zip, "xl/_rels/workbook.xml.rels") || "";
  let target = null;
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = (/\bId="([^"]+)"/.exec(m[1]) || [])[1], t = (/\bTarget="([^"]+)"/.exec(m[1]) || [])[1];
    if (id === first[1]) target = t;
  }
  if (!target || !/^(\/?xl\/)?worksheets\/[A-Za-z0-9_]+\.xml$/.test(target)) throw new Error("the workbook's first worksheet could not be found");
  const path = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : "xl/" + target;
  const shared = [];
  const sst = readText(zip, "xl/sharedStrings.xml");
  if (sst) for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]));
  const sheet = readText(zip, path);
  if (!sheet) throw new Error("the first worksheet is empty or missing");
  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    if (rows.length > MAX_ROWS + 1) break;
    const row = [];
    for (const cm of (rm[1] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || "";
      const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1], type = (/\bt="([a-zA-Z]+)"/.exec(attrs) || [])[1];
      const v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
      let val = "";
      if (type === "s") val = shared[parseInt(v, 10)] ?? "";
      else if (type === "inlineStr") val = textOf(inner);
      else if (v !== undefined) val = xmlText(v);
      const idx = ref ? colIndex(ref) : row.length;
      if (idx < 0 || idx > 200) continue;
      row[idx] = val;
    }
    rows.push(Array.from(row, (x) => x ?? ""));
  }
  return rows;
}

/* bytes + kind + batch category -> { items, held_back, problems, notes } */
export function importSheet(bytes, kind, batchCategory) {
  const res = { items: [], held_back: [], problems: [], notes: [] };
  if (!isCategory(batchCategory)) return Object.assign(res, { problems: ["Choose one of the six categories for this import."], fatal: true });
  let rows;
  try {
    if (kind === "csv") rows = parseCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    else rows = parseXlsx(bytes);
  } catch (e) {
    return Object.assign(res, { problems: [e instanceof ZipError || e instanceof Error ? (kind === "csv" && e instanceof TypeError ? "the CSV file is not UTF-8 text" : e.message) : "the file could not be read"], fatal: true });
  }
  const start = rows.findIndex((r) => r.some((c) => String(c).trim()));
  if (start < 0) return Object.assign(res, { problems: ["The file is empty."], fatal: true });
  const header = rows[start].map((h) => String(h).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " "));
  const col = {};
  const ignored = [];
  header.forEach((h, i) => {
    if (!h) return;
    const k = Object.keys(HEADERS).find((key) => HEADERS[key].includes(h));
    if (k && col[k] === undefined) col[k] = i; else ignored.push(rows[start][i]);
  });
  if (col.text === undefined) return Object.assign(res, { problems: ["No headline column found. Name one column \"Headline\" (or News, Text, Summary)."], fatal: true });
  if (ignored.length) res.notes.push("Ignored columns: " + ignored.slice(0, 10).map((s) => "\"" + String(s).slice(0, 40) + "\"").join(", "));
  const body = rows.slice(start + 1);
  if (body.length > MAX_ROWS) return Object.assign(res, { problems: ["More than " + MAX_ROWS + " rows; split the file."], fatal: true });
  body.forEach((r, i) => {
    const rowNo = start + 2 + i;
    const get = (k) => (col[k] === undefined ? "" : String(r[col[k]] ?? "").trim());
    const text = get("text");
    if (!text) { if (r.some((c) => String(c).trim())) res.problems.push("Row " + rowNo + ": no headline; skipped."); return; }
    const fileCat = get("category");
    const note = [];
    if (fileCat) {
      const h = classifyHeading(fileCat);
      if (h.kind === "held-back") { res.held_back.push({ held_back: h.key, label: labelOf(h.key), text, origin: { row: rowNo, file_category: fileCat } }); return; }
      if (h.kind === "unknown") note.push("The file's Category \"" + fileCat.slice(0, 40) + "\" is not recognised; the batch category \"" + labelOf(batchCategory) + "\" was used.");
      else if (h.key !== batchCategory) note.push("The file's Category says \"" + labelOf(h.key) + "\"; the batch category \"" + labelOf(batchCategory) + "\" was used.");
    }
    const date = get("date");
    res.items.push({ category: batchCategory, text, company: get("company") || null, nse_symbol: get("symbol") || null, source_ref: get("source") || null,
      origin: { row: rowNo, file_category: fileCat || null, file_date: date || null }, notes: note });
  });
  const differing = res.items.filter((x) => x.notes.length).length;
  if (differing) res.notes.push(differing + " row(s): the file's Category differs from the batch category; the batch category was used (see each item).");
  if (res.held_back.length) res.notes.push(res.held_back.length + " row(s) held back (Expansion / Capex or Other news); not imported.");
  return res;
}
