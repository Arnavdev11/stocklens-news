// Rights / permission review for each item. Approval (and therefore signing) is BLOCKED for "needs-check" and "not-cleared".
//
//   own-wording    written by the owner in their own words
//   public-filing  based on a public exchange/company filing. A public filing is NOT permission to republish it commercially:
//                  the published wording must be independently written. The source should be recorded; if the filing's own
//                  wording is pasted into "source excerpt", approval is blocked when the item copies 8 or more consecutive words.
//   licensed       republished under a licence or written permission: the licence / permission evidence must be recorded
//   needs-check    not yet reviewed (the default for every imported item)          -> approval blocked
//   not-cleared    reviewed and not cleared                                         -> approval blocked
export const RIGHTS = Object.freeze(["own-wording", "public-filing", "licensed", "needs-check", "not-cleared"]);
export const BLOCKED = Object.freeze(["needs-check", "not-cleared"]);
export const DEFAULT_RIGHTS = "needs-check";
export const COPY_RUN = 8;

const WORD_RE = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)?/gu;
export function words(s) { return (String(s || "").normalize("NFKC").match(WORD_RE) || []).map((w) => w.replace(/\u2019/g, "'").toLowerCase()); }

/* runs of >= run consecutive words of `own` that also appear consecutively in `source` (same rule as the web News Admin) */
export function copiedRuns(own, source, run = COPY_RUN) {
  const a = words(own), b = words(source);
  if (a.length < run || b.length < run) return [];
  const grams = new Set();
  for (let i = 0; i + run <= b.length; i++) grams.add(b.slice(i, i + run).join("\u0001"));
  const hits = [];
  let k = 0;
  while (k <= a.length - run) {
    if (grams.has(a.slice(k, k + run).join("\u0001"))) {
      let j = k + run;
      while (j < a.length && grams.has(a.slice(j - run + 1, j + 1).join("\u0001"))) j++;
      hits.push(a.slice(k, j).join(" "));
      k = j;
    } else k++;
  }
  return hits;
}

/* item -> { blocks: [...], warnings: [...] } for approval */
export function rightsCheck(item) {
  const blocks = [], warnings = [];
  const r = item.rights;
  if (!RIGHTS.includes(r)) blocks.push("Rights status is missing.");
  else if (r === "needs-check") blocks.push("Rights status is \"needs-check\": review the rights before approving.");
  else if (r === "not-cleared") blocks.push("Rights status is \"not-cleared\": this item cannot be approved.");
  if (r === "licensed" && !(item.licence_evidence && item.licence_evidence.trim())) blocks.push("Licensed: record the licence or permission evidence first.");
  if (r === "public-filing") {
    warnings.push("A public filing is not permission to republish: the wording must be your own.");
    if (!item.source_ref) warnings.push("No source reference recorded (optional, but recommended for public filings).");
  }
  if (item.source_excerpt && (r === "public-filing" || r === "own-wording")) {
    const runs = copiedRuns(item.text, item.source_excerpt);
    if (runs.length) blocks.push("The wording copies " + COPY_RUN + "+ consecutive words from the source excerpt (\"" + runs[0].slice(0, 60) + "\"). Rewrite it in your own words.");
  }
  return { blocks, warnings };
}
