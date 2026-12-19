// Duplicate detection.
//   exact     same normalised wording (case, punctuation and spacing ignored) as another non-rejected item
//               - same edition date: approval is BLOCKED until one of them is rejected
//               - another date within 30 days: warning
//   similar   same company (case-insensitive) and category, same edition date, and at least 60% of the words shared
//             (Jaccard similarity of the word sets): warning only
import { words } from "./rights.mjs";

export const SIMILARITY = 0.6;
export const WINDOW_DAYS = 30;

export function normText(s) { return words(s).join(" "); }
function jaccard(a, b) {
  const A = new Set(words(a)), B = new Set(words(b));
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / (A.size + B.size - n);
}
const days = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;

/* item + all items -> { blocks, warnings, duplicate_of } */
export function duplicateCheck(item, all) {
  const blocks = [], warnings = [];
  let duplicateOf = null;
  const key = normText(item.text);
  for (const o of all) {
    if (o.id === item.id || o.status === "rejected") continue;
    const gap = Math.abs(days(o.edition_date) - days(item.edition_date));
    if (gap > WINDOW_DAYS) continue;
    if (key && normText(o.text) === key) {
      if (gap === 0) { blocks.push("Exact duplicate of another item for " + item.edition_date + " (" + o.id + "). Reject one of them."); duplicateOf = duplicateOf || o.id; }
      else warnings.push("Same wording was used for " + o.edition_date + " (" + o.id + ").");
      continue;
    }
    if (gap === 0 && item.company && o.company && item.company.toLowerCase() === o.company.toLowerCase() && item.category === o.category && jaccard(item.text, o.text) >= SIMILARITY)
      warnings.push("Very similar to another " + item.company + " item for the same date (" + o.id + ").");
  }
  return { blocks, warnings, duplicate_of: duplicateOf };
}
