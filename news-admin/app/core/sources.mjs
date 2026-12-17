// document_sha256 for a signed "publish" edition (Phase 1 field; traceability only - it is signed but not checked by Cloudflare).
//
// Every item records the source it came from. A source is { kind, sha256 }:
//   docx   SHA-256 of the .docx file's bytes, exactly as read from disk
//   xlsx   SHA-256 of the .xlsx file's bytes
//   csv    SHA-256 of the .csv file's bytes
//   text   SHA-256 of the UTF-8 bytes of pasted text after converting CRLF and CR line endings to LF (nothing else changed);
//          an item typed directly into the app counts as pasted text consisting of exactly that item's text
//
// For the items in an edition:
//   1. If they all come from ONE source and it is a .docx file:  document_sha256 = that file's SHA-256.
//   2. Otherwise:  take the distinct sources, write each as  "<kind>:<sha256>"  (lower-case hex), sort the lines by plain
//      code-unit order, and compute
//        document_sha256 = SHA-256( UTF-8( "stocklens-news-sources/v1\n" + lines.join("\n") + "\n" ) )
// A withdrawal has document_sha256 = null (Phase 1 rule).
import { createHash } from "node:crypto";

export const KINDS = Object.freeze(["docx", "xlsx", "csv", "text"]);
export const DOMAIN = "stocklens-news-sources/v1";
const HEX = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
export function textSourceHash(text) { return sha256Hex(Buffer.from(String(text).replace(/\r\n?/g, "\n"), "utf8")); }

/* [{kind, sha256}, ...] -> hex */
export function documentSha256(sources) {
  if (!Array.isArray(sources) || !sources.length) throw new Error("an edition needs at least one source");
  for (const s of sources) if (!KINDS.includes(s.kind) || !HEX.test(s.sha256)) throw new Error("bad source record");
  const lines = [...new Set(sources.map((s) => s.kind + ":" + s.sha256))].sort();
  if (lines.length === 1 && lines[0].startsWith("docx:")) return lines[0].slice(5);
  return sha256Hex(Buffer.from(DOMAIN + "\n" + lines.join("\n") + "\n", "utf8"));
}
