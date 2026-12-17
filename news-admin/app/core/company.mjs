// Company name from the start of a headline, e.g. "Coal India – Wins 975 MW ..." -> "Coal India".
// Only text that is literally in the headline is ever returned; nothing is invented. When unsure, the result is null
// (confidence "none") and the field stays empty and editable. A company name is never required.
const SEPARATORS = [
  { re: /^(.{2,90}?)\s+[\u2013\u2014]\s+\S/, method: "dash", confidence: "high" },     // en dash / em dash
  { re: /^(.{2,90}?):\s+\S/, method: "colon", confidence: "high" },
  { re: /^(.{2,90}?)\s+\|\s+\S/, method: "bar", confidence: "medium" },
  { re: /^(.{2,90}?)\s+-\s+\S/, method: "hyphen", confidence: "medium" },
];
const GENERIC = new Set(["update", "updates", "news", "breaking", "order win", "order wins", "board meeting", "corporate action", "announcement",
  "credit rating", "rating", "acquisition", "merger", "fundraising", "management change", "note", "important", "alert", "result", "results"]);

export function extractCompany(headline) {
  const text = String(headline || "").normalize("NFC").trim();
  for (const s of SEPARATORS) {
    const m = s.re.exec(text);
    if (!m) continue;
    const cand = m[1].trim();
    const words = cand.split(/\s+/);
    if (words.length > 8) return none();
    if (!/^[\p{Lu}\p{Lo}\p{N}]/u.test(cand)) return none();           // must start like a name (capital, non-Latin letter or digit)
    if (/[.!?]$/.test(cand) && !/(?:Ltd|Limited|Inc|Corp|Co|Pvt)\.$/i.test(cand)) return none();
    if (/^\d+([.,]\d+)?%?$/.test(cand)) return none();
    if (GENERIC.has(cand.toLowerCase())) return none();
    if (!text.startsWith(cand)) return none();                          // never anything that is not literally there
    return { company: cand, confidence: s.confidence, method: s.method };
  }
  return none();
}
function none() { return { company: null, confidence: "none", method: null }; }
