// Minimal, defensive ZIP reader (for .docx and .xlsx) and writer (tests only). Main process only (uses node:zlib).
// Refuses: encrypted entries, ZIP64, unknown compression, too many entries, oversized or "zip bomb" content, and any part whose
// CRC-32 does not match the checksum recorded in the ZIP directory (damaged or altered content).
import zlib from "node:zlib";

export const ZIP_LIMITS = Object.freeze({ MAX_FILE: 25 * 1024 * 1024, MAX_ENTRIES: 5000, MAX_ENTRY: 32 * 1024 * 1024, MAX_TOTAL: 96 * 1024 * 1024 });

export class ZipError extends Error {}

function u16(b, o) { return b[o] | (b[o + 1] << 8); }
function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

/* CRC-32 (IEEE 802.3, the ZIP checksum), table-driven; self-contained so it does not depend on the runtime's zlib version */
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(u8) { let c = 0xffffffff; for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/* bytes -> Map(name -> { size, read(): Uint8Array }) */
export function readZip(bytes, limits = ZIP_LIMITS) {
  if (!(bytes instanceof Uint8Array)) throw new ZipError("not a file");
  if (bytes.length > limits.MAX_FILE) throw new ZipError("the file is larger than " + Math.round(limits.MAX_FILE / 1048576) + " MB");
  if (bytes.length < 22 || u32(bytes, 0) !== 0x04034b50) throw new ZipError("not a ZIP-based Office file");
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ZipError("damaged file (no ZIP directory)");
  const count = u16(bytes, eocd + 10), cdSize = u32(bytes, eocd + 12), cdOff = u32(bytes, eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff || cdSize === 0xffffffff) throw new ZipError("ZIP64 files are not supported");
  if (count > limits.MAX_ENTRIES) throw new ZipError("too many parts inside the file");
  if (cdOff + cdSize > eocd) throw new ZipError("damaged file (ZIP directory)");
  const out = new Map();
  let p = cdOff, total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || u32(bytes, p) !== 0x02014b50) throw new ZipError("damaged file (ZIP entry)");
    const flags = u16(bytes, p + 8), method = u16(bytes, p + 10), crc = u32(bytes, p + 16), csize = u32(bytes, p + 20), usize = u32(bytes, p + 24);
    const nlen = u16(bytes, p + 28), xlen = u16(bytes, p + 30), clen = u16(bytes, p + 32), loc = u32(bytes, p + 42);
    const name = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw new ZipError("encrypted (password-protected) files are not supported");
    if (csize === 0xffffffff || usize === 0xffffffff || loc === 0xffffffff) throw new ZipError("ZIP64 files are not supported");
    if (method !== 0 && method !== 8) throw new ZipError("unsupported compression inside the file");
    if (usize > limits.MAX_ENTRY) throw new ZipError("a part inside the file is too large");
    total += usize;
    if (total > limits.MAX_TOTAL) throw new ZipError("the file's contents are too large");
    if (out.has(name)) throw new ZipError("damaged file (duplicate part " + name.slice(0, 60) + ")");
    out.set(name, {
      size: usize,
      read() {
        if (loc + 30 > bytes.length || u32(bytes, loc) !== 0x04034b50) throw new ZipError("damaged file (local header)");
        const start = loc + 30 + u16(bytes, loc + 26) + u16(bytes, loc + 28);
        if (start + csize > bytes.length) throw new ZipError("damaged file (truncated part)");
        const data = bytes.subarray(start, start + csize);
        let res;
        if (method === 0) res = data;
        else {
          try { res = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, limits.MAX_ENTRY) }); }
          catch (e) { throw new ZipError("damaged or oversized part inside the file"); }
        }
        if (res.length !== usize) throw new ZipError("damaged file (size mismatch)");
        if (crc32(res) !== crc) throw new ZipError("damaged file (checksum mismatch in " + name.slice(0, 60) + ")");
        return new Uint8Array(res.buffer, res.byteOffset, res.length);
      },
    });
  }
  return out;
}

export function readText(zip, name) {
  const e = zip.get(name);
  if (!e) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(e.read()); }
  catch (err) { if (err instanceof ZipError) throw err; throw new ZipError("a part inside the file is not valid UTF-8"); }
}

/* TESTS ONLY: [{name, data: Uint8Array|string}] -> zip bytes (deflated) */
export function writeZip(files) {
  const enc = new TextEncoder(), locals = [], central = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const comp = zlib.deflateRawSync(data), crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, Buffer.from(name), comp); central.push(ch, Buffer.from(name));
    off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
