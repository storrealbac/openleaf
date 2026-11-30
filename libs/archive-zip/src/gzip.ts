// gzip (RFC 1952) and zlib (RFC 1950) on fflate's inflater, with the checks
// fflate's own gunzipSync and unzlibSync leave out: they verify neither the
// CRC-32 nor the Adler-32, read only the first gzip member, size their output
// from a trailer they do not check, and accept bytes after the data. Every
// failure here throws before anything is returned, so a caller never sees part
// of the data.
import { Inflate } from 'fflate';

export class CompressedFormatError extends Error {}

/** The inflater's internal state after a final push (fflate 0.8.3, pinned): what is left of the input, and the bit position in it. */
interface InflaterInternals {
  p: Uint8Array;
  s: { p: number; f?: number; l?: unknown };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(parts: readonly Uint8Array[]): number {
  let c = ~0;
  for (const bytes of parts) {
    for (let i = 0; i < bytes.length; i++) c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  }
  return ~c >>> 0;
}

function adler32(parts: readonly Uint8Array[]): number {
  let a = 1;
  let b = 0;
  for (const bytes of parts) {
    // 5552 bytes is the most that can be summed before b can pass 2^32 (RFC 1950's NMAX).
    for (let start = 0; start < bytes.length; start += 5552) {
      const end = Math.min(bytes.length, start + 5552);
      for (let i = start; i < end; i++) {
        a += bytes[i] as number;
        b += a;
      }
      a %= 65521;
      b %= 65521;
    }
  }
  return ((b << 16) | a) >>> 0;
}

function u32le(bytes: Uint8Array, at: number): number {
  return ((bytes[at] as number) | ((bytes[at + 1] as number) << 8) | ((bytes[at + 2] as number) << 16) | ((bytes[at + 3] as number) << 24)) >>> 0;
}

function u32be(bytes: Uint8Array, at: number): number {
  return (((bytes[at] as number) << 24) | ((bytes[at + 1] as number) << 16) | ((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number)) >>> 0;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1 && parts[0]) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Inflates the raw deflate data that starts at `from`; returns its output, in chunks, and the offset just past its last block. */
function inflateRaw(bytes: Uint8Array, from: number, what: string): { chunks: Uint8Array[]; size: number; end: number } {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const inflater = new Inflate((chunk) => {
    if (chunk.length) chunks.push(chunk);
    size += chunk.length;
  });
  try {
    inflater.push(bytes.subarray(from), true);
  } catch (error) {
    throw new CompressedFormatError(`${what}: the compressed data is damaged or cut short (${error instanceof Error ? error.message : String(error)})`);
  }
  const state = inflater as unknown as InflaterInternals;
  if (!state.s.f || state.s.l) throw new CompressedFormatError(`${what}: the compressed data is cut short`);
  // fflate keeps the input from the byte holding the last bit it read; a byte only partly read belongs to the deflate data.
  const left = state.p.length - (state.s.p & 7 ? 1 : 0);
  const end = bytes.length - left;
  if (left < 0 || end < from) throw new CompressedFormatError(`${what}: the compressed data is cut short`);
  return { chunks, size, end };
}

/** Where the deflate data of the gzip member at `at` starts. */
function gzipHeaderEnd(bytes: Uint8Array, at: number): number {
  if (bytes.length - at < 18) throw new CompressedFormatError('gunzip: not gzip data (too short)');
  if (bytes[at] !== 0x1f || bytes[at + 1] !== 0x8b) throw new CompressedFormatError('gunzip: not gzip data');
  if (bytes[at + 2] !== 8) throw new CompressedFormatError('gunzip: not deflate-compressed gzip data');
  const flags = bytes[at + 3] as number;
  if (flags & 0xe0) throw new CompressedFormatError('gunzip: reserved header flags are set');
  let p = at + 10;
  if (flags & 4) {
    if (p + 2 > bytes.length) throw new CompressedFormatError('gunzip: the header is cut short');
    p += 2 + ((bytes[p] as number) | ((bytes[p + 1] as number) << 8));
  }
  for (const flag of [8, 16]) {
    if (!(flags & flag)) continue;
    while (p < bytes.length && bytes[p] !== 0) p++;
    p++;
  }
  if (flags & 2) {
    if (p + 2 > bytes.length) throw new CompressedFormatError('gunzip: the header is cut short');
    const expected = (bytes[p] as number) | ((bytes[p + 1] as number) << 8);
    if ((crc32([bytes.subarray(at, p)]) & 0xffff) !== expected) throw new CompressedFormatError('gunzip: the header checksum is wrong');
    p += 2;
  }
  if (p >= bytes.length) throw new CompressedFormatError('gunzip: the header is cut short');
  return p;
}

/** Every member, joined. Throws CompressedFormatError on anything else. */
export function gunzip(bytes: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [];
  let at = 0;
  do {
    const { chunks, size, end } = inflateRaw(bytes, gzipHeaderEnd(bytes, at), 'gunzip');
    if (end + 8 > bytes.length) throw new CompressedFormatError('gunzip: the trailer is cut short');
    if (crc32(chunks) !== u32le(bytes, end)) throw new CompressedFormatError('gunzip: the CRC-32 is wrong');
    if (size >>> 0 !== u32le(bytes, end + 4)) throw new CompressedFormatError('gunzip: the length in the trailer is wrong');
    out.push(...chunks);
    at = end + 8;
  } while (at < bytes.length);
  return join(out);
}

/** Bytes a PDF writer may leave between the data and `endstream` when its /Length counts them. */
function isPdfWhitespace(byte: number): boolean {
  return byte === 0x0a || byte === 0x0d || byte === 0x20 || byte === 0x09 || byte === 0x0c || byte === 0x00;
}

/** One zlib stream, optionally followed by white space. Throws CompressedFormatError on anything else. */
export function inflate(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 7) throw new CompressedFormatError('inflate: not zlib data (too short)');
  const cmf = bytes[0] as number;
  const flg = bytes[1] as number;
  if ((cmf & 15) !== 8 || cmf >> 4 > 7 || ((cmf << 8) | flg) % 31 !== 0) throw new CompressedFormatError('inflate: not zlib data');
  if (flg & 0x20) throw new CompressedFormatError('inflate: zlib data with a preset dictionary is not supported');
  const { chunks, end } = inflateRaw(bytes, 2, 'inflate');
  if (end + 4 > bytes.length) throw new CompressedFormatError('inflate: the checksum is cut short');
  if (adler32(chunks) !== u32be(bytes, end)) throw new CompressedFormatError('inflate: the Adler-32 is wrong');
  for (let i = end + 4; i < bytes.length; i++) {
    if (!isPdfWhitespace(bytes[i] as number)) throw new CompressedFormatError('inflate: bytes after the zlib data');
  }
  return join(chunks);
}
