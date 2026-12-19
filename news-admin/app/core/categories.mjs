// The six Phase 1 categories (unchanged) and how headings / spreadsheet "Category" values map to them.
// "Expansion / Capex" and "Other" news are HELD BACK: recognised, reported, never imported, never put under another category.
// Anything else is UNKNOWN: reported, never guessed.
import { CATEGORIES, CATEGORY_KEYS } from "./phase1.mjs";

export { CATEGORIES, CATEGORY_KEYS };
export const HELD_BACK = Object.freeze([
  { key: "expansion-capex", label: "Expansion / Capex" },
  { key: "other", label: "Other news" },
]);

/* normalised heading text -> category key or held-back key */
const MAP = new Map();
function add(key, names) { for (const n of names) MAP.set(norm(n), key); }
add("order-wins", ["Order Wins / New Projects", "Order Wins", "Order Win", "New Projects", "Orders", "Order Wins and New Projects"]);
add("acquisitions", ["Acquisition / Strategic Investment", "Acquisitions", "Acquisition", "Strategic Investment", "Acquisitions / Strategic Investments"]);
add("mergers-jvs", ["Merger / Demerger / JV", "Mergers & JVs", "Mergers and JVs", "Merger", "Mergers", "Demerger", "JV", "Joint Venture", "Mergers / Demergers / JVs", "Merger / Demerger / Joint Venture"]);
add("fundraising", ["Fundraising / OFS / Preferential Issue / Buyback", "Fundraising", "Fund Raising", "Fund-raising", "Fundraising / Buyback"]);
add("management-changes", ["Management / Board Changes", "Management Changes", "Management Change", "Board Changes", "Management"]);
add("credit-ratings", ["Credit Rating", "Credit Ratings", "Ratings", "Rating"]);
add("expansion-capex", ["Expansion / Capex", "Expansion", "Capex", "Expansion / Capex / New Plants", "Capacity Expansion", "Expansion & Capex", "Expansion and Capex"]);
add("other", ["Other", "Others", "Other News", "Other Announcements", "Other Updates", "Miscellaneous"]);

/* "1. Order Wins / New Projects" -> "order wins / new projects" (numbering, case, spacing and "&"/"and" normalised) */
export function norm(s) {
  return String(s).normalize("NFKC").toLowerCase()
    .replace(/^\s*(?:\(?\d{1,2}[.)]|\(?[a-z][.)]|[ivx]{1,4}[.)])\s*/, "")
    .replace(/[:\-\u2013\u2014]\s*$/, "")
    .replace(/\s*&\s*/g, " and ").replace(/\s*\/\s*/g, " / ").replace(/\s+/g, " ").trim();
}

/* -> { kind: "category"|"held-back"|"unknown", key } */
export function classifyHeading(text) {
  const key = MAP.get(norm(text));
  if (!key) return { kind: "unknown", key: null };
  return CATEGORY_KEYS.includes(key) ? { kind: "category", key } : { kind: "held-back", key };
}
export function isCategory(key) { return CATEGORY_KEYS.includes(key); }
export function labelOf(key) {
  const c = CATEGORIES.find((x) => x.key === key) || HELD_BACK.find((x) => x.key === key);
  return c ? c.label : key;
}
