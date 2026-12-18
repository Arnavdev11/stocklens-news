// Category-wise Word document (.docx) -> draft items. Untrusted input: parsed as text only, never rendered as markup.
//
// Expected layout (the owner's daily document):
//   title paragraph            "Corporate Announcements – 9 December 2026"     (used only to suggest the edition date)
//   subtitle (preview only)    "Short, category-wise summary | Duplicate announcements consolidated"   (ignored)
//   heading paragraph          "1. Order Wins / New Projects"  (not a Word list item)
//   items                      Word list paragraphs under the heading - numbering applied directly OR through a paragraph style
//                              such as Word's "List Number" (see paragraphs()); each becomes one item, wording kept exactly
// Recognised headings map to the six categories; "Expansion / Capex" and "Other" are held back (reported, not imported);
// unknown headings are reported and their items are NOT imported. Nothing is guessed.
import { readZip, readText, ZipError } from "./zip.mjs";
import { classifyHeading, labelOf } from "./categories.mjs";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function xmlText(s) {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e[0] !== "#") return ENTITIES[e];
    const cp = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "\ufffd";
  });
}

const attr = (frag, re) => { const m = re.exec(frag); return m ? m[1] : null; };
const ppOf = (inner) => (/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(inner) || [, ""])[1];
const numOf = (ppr) => {                                       // direct numbering in a pPr: { numId, ilvl } (either may be null)
  const np = (/<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/.exec(ppr) || [])[1];
  if (np === undefined) return null;
  return { numId: attr(np, /<w:numId\b[^>]*w:val="([^"]*)"/), ilvl: attr(np, /<w:ilvl\b[^>]*w:val="([^"]*)"/) };
};
const isOn = (frag, tag) => { const m = new RegExp("<w:" + tag + "(\\s[^>]*)?\\/?>").exec(frag); return !!m && !/w:val="(0|false|off)"/.test(m[1] || ""); };

/* word/styles.xml -> { byId: Map(id -> {name, basedOn, num, outline, bold}), defaultId } */
export function parseStyles(xml) {
  const byId = new Map();
  let defaultId = null;
  for (const m of String(xml || "").matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    if (!/w:type="paragraph"/.test(m[1])) continue;
    const id = attr(m[1], /w:styleId="([^"]*)"/);
    if (!id) continue;
    if (/w:default="(1|true)"/.test(m[1])) defaultId = id;
    const ppr = ppOf(m[2]), rpr = (/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(m[2]) || [, ""])[1];
    byId.set(id, { name: (attr(m[2], /<w:name\b[^>]*w:val="([^"]*)"/) || "").toLowerCase(), basedOn: attr(m[2], /<w:basedOn\b[^>]*w:val="([^"]*)"/),
      num: numOf(ppr), outline: attr(ppr, /<w:outlineLvl\b[^>]*w:val="(\d)"/), bold: isOn(rpr, "b") });
  }
  return { byId, defaultId };
}

/* word/numbering.xml -> Map(numId -> Map(ilvl -> numFmt)) (lvlOverride taken into account) */
export function parseNumbering(xml) {
  const abs = new Map(), out = new Map();
  const levels = (frag) => { const l = new Map(); for (const m of frag.matchAll(/<w:lvl\b[^>]*w:ilvl="(\d)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) l.set(m[1], attr(m[2], /<w:numFmt\b[^>]*w:val="([^"]*)"/) || "decimal"); return l; };
  for (const m of String(xml || "").matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) abs.set(m[1], levels(m[2]));
  for (const m of String(xml || "").matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const lv = new Map(abs.get(attr(m[2], /<w:abstractNumId\b[^>]*w:val="(\d+)"/)) || []);
    for (const o of m[2].matchAll(/<w:lvlOverride\b[^>]*w:ilvl="(\d)"[^>]*>([\s\S]*?)<\/w:lvlOverride>/g)) for (const [k, v] of levels(o[2])) lv.set(k, v);
    out.set(m[1], lv);
  }
  return out;
}

/* Walk a paragraph style and the styles it is based on (cycle-safe). */
function chain(styles, id) {
  const seen = new Set(), out = [];
  for (let cur = id; cur && !seen.has(cur) && out.length < 30; cur = (styles.byId.get(cur) || {}).basedOn) { seen.add(cur); const st = styles.byId.get(cur); if (!st) break; out.push(st); }
  return out;
}

/* word/document.xml (+ styles, numbering) -> [{ text, list, level, format, style, heading, bold }]
   A paragraph is a Word LIST paragraph when it has numbering, either directly (w:numPr in the paragraph) or INHERITED from its
   paragraph style or any style that style is based on (e.g. Word's built-in "List Number" / "List Bullet", or a custom style
   based on them). The nearest definition wins; numId 0 means "numbering removed"; a numId must exist in numbering.xml (when
   that part is present) and its level must not have the format "none". */
export function paragraphs(xml, styles = { byId: new Map(), defaultId: null }, numbering = null) {
  const body = (/<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(xml) || [, ""])[1];
  const out = [];
  const pre = /<w:p\b[^>]*\/>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let m;
  while ((m = pre.exec(body))) {
    const inner = m[1] || "";
    const ppr = ppOf(inner);
    const style = attr(ppr, /<w:pStyle\b[^>]*w:val="([^"]*)"/) || styles.defaultId || "";
    const sts = chain(styles, style);
    // numbering: direct first, then the style chain; numId and ilvl are resolved separately (a paragraph may set only ilvl)
    let numId = null, ilvl = null;
    for (const src of [numOf(ppr), ...sts.map((x) => x.num)]) {
      if (!src) continue;
      if (numId === null && src.numId !== null) numId = src.numId;
      if (ilvl === null && src.ilvl !== null) ilvl = src.ilvl;
    }
    let list = numId !== null && numId !== "0", format = null;
    if (list && numbering) {
      const lv = numbering.get(numId);
      if (!lv) list = false;
      else { format = lv.get(ilvl || "0") || "decimal"; if (format === "none") list = false; }
    }
    const outline = attr(ppr, /<w:outlineLvl\b[^>]*w:val="(\d)"/) ?? (sts.find((x) => x.outline !== null) || {}).outline ?? null;
    const heading = sts.some((x) => /^(heading [1-9]|title|subtitle)$/.test(x.name)) || (outline !== null && outline !== "9");
    let text = "", textRuns = 0, boldRuns = 0;
    const runs = inner.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/, "").replace(/<w:del\b[\s\S]*?<\/w:del>/g, "");
    const styleBold = sts.some((x) => x.bold);
    // text runs in order; deleted (tracked-change) text is skipped; tabs and breaks become a space
    for (const r of runs.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
      const rpr = (/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/.exec(r[1]) || [, ""])[1];
      let rt = "";
      for (const t of r[1].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g)) rt += t[1] !== undefined ? xmlText(t[1]) : " ";
      text += rt;
      if (rt.trim()) { textRuns++; if (/<w:b(\s[^>]*)?\/?>/.test(rpr) ? isOn(rpr, "b") : styleBold) boldRuns++; }
    }
    out.push({ text, list, level: list ? +(ilvl || 0) : null, format: list ? (format || "decimal") : null, style, heading, bold: textRuns > 0 && boldRuns === textRuns });
  }
  return out;
}

const SUBTITLE_RE = /category-wise summary|duplicate announcements consolidated/i;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/* "Corporate Announcements – 9 December 2026" -> "2026-12-09" or null */
export function dateFromTitle(title) {
  const m = /(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})/.exec(title || "");
  if (!m) return null;
  const mi = MONTHS.findIndex((x) => x.startsWith(m[2].toLowerCase()) && m[2].length >= 3);
  if (mi < 0) return null;
  const d = new Date(Date.UTC(+m[3], mi, +m[1]));
  if (d.getUTCDate() !== +m[1] || d.getUTCMonth() !== mi) return null;
  return d.toISOString().slice(0, 10);
}

/* .docx bytes -> { title, suggested_date, items:[{category, text, origin}], held_back:[...], problems:[...], notes:[...] } */
export function importDocx(bytes) {
  let zip;
  try { zip = readZip(bytes); } catch (e) { return fail(e instanceof ZipError ? e.message : "not a Word document"); }
  const ct = readText(zip, "[Content_Types].xml");
  if (!ct || !/wordprocessingml\.document\.main\+xml/.test(ct)) return fail("not a Word (.docx) document");
  if (zip.has("word/vbaProject.bin")) return fail("documents with macros are not accepted");
  const xml = readText(zip, "word/document.xml");
  if (!xml) return fail("the Word document has no main text");
  const paras = paragraphs(xml, parseStyles(readText(zip, "word/styles.xml")), zip.has("word/numbering.xml") ? parseNumbering(readText(zip, "word/numbering.xml")) : null);
  const res = { title: null, suggested_date: null, items: [], held_back: [], problems: [], notes: [] };
  let section = null;           // { kind, key, heading }
  let pi = 0;
  const TYPED_NUMBER = /^\s*(?:\(?\d{1,3}[.)]|[\u2022\u00b7*\-\u2013])\s+\S/;
  // a short line without sentence punctuation or a news-style separator: reads like a heading, not like a news item
  const shortHeading = (t) => t.split(/\s+/).length <= 6 && !/[.!?]$/.test(t) && !/\s[\u2013\u2014-]\s|:\s/.test(t);
  for (const p of paras) {
    pi++;
    const text = p.text.trim();
    if (!text) continue;
    // 1. a recognised heading is a heading wherever it appears (typed, Heading style, or even numbered by Word)
    const h = classifyHeading(text);
    if (h.kind !== "unknown") { section = { kind: h.kind, key: h.key, heading: text }; if (h.kind === "held-back") res.notes.push("Held back (not imported): section \"" + text + "\""); continue; }
    // 2. the document title (first ordinary paragraph before any heading) and the preview-only subtitle
    if (!section && !res.title && !p.list) { res.title = text; res.suggested_date = dateFromTitle(text); continue; }
    if (SUBTITLE_RE.test(text)) continue;
    // 3. an unrecognised heading: Heading/Title style or outline level, or a short bold or typed-numbered line that is not a list item.
    //    Its items are NOT imported, so they can never land in the previous category.
    if (p.heading || (!p.list && shortHeading(text) && (p.bold || TYPED_NUMBER.test(text)))) {
      section = { kind: "unknown", key: null, heading: text };
      res.problems.push("Unknown heading \"" + clip(text) + "\" (paragraph " + pi + "): its items were NOT imported. Rename it to one of the six categories.");
      continue;
    }
    // 4. Word list paragraphs (numbered or bulleted, direct or through a style such as "List Number") are the news items
    if (p.list) {
      if (!section) { res.problems.push("List item before any category heading (paragraph " + pi + ") was not imported: \"" + clip(text) + "\""); continue; }
      if (section.kind === "unknown") continue;
      if (p.level > 0) { res.notes.push("Sub-level list entry under \"" + clip(section.heading) + "\" ignored (paragraph " + pi + "): \"" + clip(text) + "\""); continue; }
      if (section.kind === "held-back") { res.held_back.push({ held_back: section.key, label: labelOf(section.key), text, origin: { paragraph: pi, heading: section.heading } }); continue; }
      res.items.push({ category: section.key, text, origin: { paragraph: pi, heading: section.heading, list: p.format } });
      continue;
    }
    // 5. not a list paragraph: typed numbering looks like an item but is not a Word list -> reported, not guessed;
    //    any other paragraph is explanatory text -> ignored, with a note
    if (TYPED_NUMBER.test(text)) { res.problems.push("Paragraph " + pi + " has typed numbering, not Word list numbering, and was not imported: \"" + clip(text) + "\". Apply Word numbering (Home > Numbering) or use the Paste import."); continue; }
    res.notes.push("Paragraph " + pi + " ignored (explanatory text, not a list item): \"" + clip(text) + "\"");
  }
  if (!res.items.length && !res.problems.length) res.problems.push("No items found under any of the six category headings.");
  return res;
}
function fail(msg) { return { title: null, suggested_date: null, items: [], held_back: [], problems: [msg], notes: [], fatal: true }; }
function clip(s) { return s.length > 80 ? s.slice(0, 77) + "..." : s; }
