// Pasted text -> items, one per non-empty line, all in the chosen batch category.
// A leading list marker ("1.", "2)", "-", "*", bullet) is removed and noted on the item; nothing else in the wording changes.
// A line that is just a category heading is skipped (the batch category applies); a held-back heading ("Expansion / Capex",
// "Other") holds back the lines that follow it until the next heading.
import { classifyHeading, isCategory, labelOf } from "./categories.mjs";

export const MAX_PASTE_CHARS = 200000;
const MARKER = /^(?:\(?\d{1,3}[.)]|[-*\u2022\u00b7\u25aa\u2013])\s+/;

/* the exact text used for the source hash: line endings normalised to "\n", nothing else changed */
export function pasteSourceText(text) { return String(text).replace(/\r\n?/g, "\n"); }

export function importPaste(text, batchCategory) {
  const res = { items: [], held_back: [], problems: [], notes: [] };
  if (!isCategory(batchCategory)) return Object.assign(res, { problems: ["Choose one of the six categories for this import."], fatal: true });
  if (typeof text !== "string" || !text.trim()) return Object.assign(res, { problems: ["Nothing was pasted."], fatal: true });
  if (text.length > MAX_PASTE_CHARS) return Object.assign(res, { problems: ["The pasted text is too long (over " + MAX_PASTE_CHARS + " characters)."], fatal: true });
  let held = null;
  pasteSourceText(text).split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const h = classifyHeading(line);
    if (h.kind === "category") { held = null; res.notes.push("Line " + (i + 1) + " looks like a heading (\"" + line.slice(0, 40) + "\"); skipped - the batch category \"" + labelOf(batchCategory) + "\" applies."); return; }
    if (h.kind === "held-back") { held = h.key; res.notes.push("Line " + (i + 1) + ": \"" + line.slice(0, 40) + "\" section held back; its lines were not imported."); return; }
    if (held) { res.held_back.push({ held_back: held, label: labelOf(held), text: line, origin: { line: i + 1 } }); return; }
    const m = MARKER.exec(line);
    const body = m ? line.slice(m[0].length).trim() : line;
    if (!body) return;
    res.items.push({ category: batchCategory, text: body, origin: { line: i + 1 }, notes: m ? ["Leading list marker \"" + m[0].trim() + "\" removed."] : [] });
  });
  if (!res.items.length && !res.held_back.length) res.problems.push("No items found in the pasted text.");
  return res;
}
