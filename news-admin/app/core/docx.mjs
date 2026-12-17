// Category-wise Word document (.docx) -> draft items. Untrusted input: parsed as text only, never rendered as markup.
//
// Expected layout (the owner's daily document):
//   title paragraph            "Corporate Announcements – 9 December 2026"     (used only to suggest the edition date)
//   subtitle (preview only)    "Short, category-wise summary | Duplicate announcements consolidated"   (ignored)
//   heading paragraph          "1. Order Wins / New Projects"  (not a Word list item)
//   items                      Word numbered-list paragraphs under the heading; each becomes one item, wording kept exactly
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

/* word/document.xml -> [{ text, list, style }] */
export function paragraphs(xml) {
  const body = (/<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(xml) || [, ""])[1];
  const out = [];
  const pre = /<w:p\b[^>]*\/>|<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let m;
  while ((m = pre.exec(body))) {
    const inner = m[1] || "";
    const ppr = (/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(inner) || [, ""])[1];
    const list = /<w:numPr\b/.test(ppr);
    const style = (/<w:pStyle\b[^>]*w:val="([^"]*)"/.exec(ppr) || [, ""])[1];
    let text = "";
    const tre = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>|<w:(tab|br|cr)\b[^>]*\/>|<w:delText\b[\s\S]*?<\/w:delText>/g;
    let t;
    // text runs in order; deleted (tracked-change) text is skipped; tabs and breaks become a space
    const runs = inner.replace(/<w:pPr\b[\s\S]*?<\/w:pPr>/, "").replace(/<w:del\b[\s\S]*?<\/w:del>/g, "");
    while ((t = tre.exec(runs))) {
      if (t[1] !== undefined) text += xmlText(t[1]);
      else if (t[2]) text += " ";
    }
    out.push({ text, list, style });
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
  const paras = paragraphs(xml);
  const res = { title: null, suggested_date: null, items: [], held_back: [], problems: [], notes: [] };
  let section = null;           // { kind, key, heading, index }
  let pi = 0;
  for (const p of paras) {
    pi++;
    const text = p.text.trim();
    if (!text) continue;
    if (!p.list) {
      const h = classifyHeading(text);
      const headingLike = h.kind !== "unknown" || /^\s*\(?\d{1,2}[.)]\s+\S/.test(text) || /^heading/i.test(p.style);
      if (h.kind !== "unknown") { section = { kind: h.kind, key: h.key, heading: text, para: pi }; if (h.kind === "held-back") res.notes.push("Held back (not imported): section \"" + text + "\""); continue; }
      if (!section && !res.title) { res.title = text; res.suggested_date = dateFromTitle(text); continue; }
      if (SUBTITLE_RE.test(text)) continue;                                         // preview-only subtitle
      if (headingLike) { section = { kind: "unknown", key: null, heading: text, para: pi }; res.problems.push("Unknown heading \"" + clip(text) + "\" (paragraph " + pi + "): its items were NOT imported. Rename it to one of the six categories."); continue; }
      res.problems.push("Paragraph " + pi + " is not a numbered list item and was not imported: \"" + clip(text) + "\"");
      continue;
    }
    if (!section) { res.problems.push("List item before any category heading (paragraph " + pi + ") was not imported: \"" + clip(text) + "\""); continue; }
    if (section.kind === "unknown") continue;
    if (section.kind === "held-back") { res.held_back.push({ held_back: section.key, label: labelOf(section.key), text, origin: { paragraph: pi, heading: section.heading } }); continue; }
    res.items.push({ category: section.key, text, origin: { paragraph: pi, heading: section.heading } });
  }
  if (!res.items.length && !res.problems.length) res.problems.push("No items found under any of the six category headings.");
  return res;
}
function fail(msg) { return { title: null, suggested_date: null, items: [], held_back: [], problems: [msg], notes: [], fatal: true }; }
function clip(s) { return s.length > 80 ? s.slice(0, 77) + "..." : s; }
