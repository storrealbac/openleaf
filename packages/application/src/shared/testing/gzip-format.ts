// gzip (RFC 1952) and zlib (RFC 1950) with stored deflate blocks (RFC 1951
// 3.2.4) only: enough for the core's tests and fakes to make and read the
// formats without a compressor. The real adapter is libs/archive-zip.
import { crc32 } from './zip-format';

const MAX_STORED = 0xffff;

/** Adler-32 (RFC 1950 8.2). */
export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Deflate data of stored blocks. */
function storedBlocks(bytes: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(bytes.length / MAX_STORED));
  const out = new Uint8Array(bytes.length + blocks * 5);
  let at = 0;
  for (let i = 0; i < blocks; i++) {
    const chunk = bytes.subarray(i * MAX_STORED, (i + 1) * MAX_STORED);
    out[at++] = i === blocks - 1 ? 1 : 0; // BFINAL, BTYPE 00
    out[at++] = chunk.length & 0xff;
    out[at++] = chunk.length >>> 8;
    out[at++] = ~chunk.length & 0xff;
    out[at++] = (~chunk.length >>> 8) & 0xff;
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Reads stored deflate blocks from `at`; returns the data and where the blocks end. Throws on a compressed block. */
function readStoredBlocks(bytes: Uint8Array, at: number): { data: Uint8Array; end: number } {
  const parts: Uint8Array[] = [];
  for (;;) {
    const header = bytes[at];
    if (header === undefined) throw new Error('deflate data ends early');
    if ((header & 0b110) !== 0) throw new Error('only stored deflate blocks can be read here');
    const len = (bytes[at + 1] ?? 0) | ((bytes[at + 2] ?? 0) << 8);
    const nlen = (bytes[at + 3] ?? 0) | ((bytes[at + 4] ?? 0) << 8);
    if ((len ^ 0xffff) !== nlen) throw new Error('bad stored block length');
    if (at + 5 + len > bytes.length) throw new Error('deflate data ends early');
    parts.push(bytes.subarray(at + 5, at + 5 + len));
    at += 5 + len;
    if (header & 1) break;
  }
  const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    data.set(p, o);
    o += p.length;
  }
  return { data, end: at };
}

const u32le = (n: number): number[] => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

/** gzip with stored blocks, as gzip -0 would write it (no name, no time). */
export function gzipStored(bytes: Uint8Array): Uint8Array {
  const body = storedBlocks(bytes);
  const out = new Uint8Array(10 + body.length + 8);
  out.set([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);
  out.set(body, 10);
  out.set([...u32le(crc32(bytes)), ...u32le(bytes.length)], 10 + body.length);
  return out;
}

/** Reads gzip of stored blocks, every member; throws on anything else or a bad checksum. */
export function gunzipStored(bytes: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 0;
  do {
    if (bytes[at] !== 0x1f || bytes[at + 1] !== 0x8b || bytes[at + 2] !== 8) throw new Error('not gzip data');
    const flags = bytes[at + 3] ?? 0;
    let p = at + 10;
    if (flags & 4) p += 2 + ((bytes[p] ?? 0) | ((bytes[p + 1] ?? 0) << 8));
    if (flags & 8) while (bytes[p++] !== 0) if (p > bytes.length) throw new Error('gzip header ends early');
    if (flags & 16) while (bytes[p++] !== 0) if (p > bytes.length) throw new Error('gzip header ends early');
    if (flags & 2) p += 2;
    const { data, end } = readStoredBlocks(bytes, p);
    const view = new DataView(bytes.buffer, bytes.byteOffset + end, Math.min(8, bytes.length - end));
    if (view.byteLength < 8) throw new Error('gzip data ends early');
    if (view.getUint32(0, true) !== crc32(data) || view.getUint32(4, true) !== data.length >>> 0) throw new Error('bad gzip checksum');
    parts.push(data);
    at = end + 8;
  } while (at < bytes.length);
  const out = new Uint8Array(parts.reduce((n, d) => n + d.length, 0));
  let o = 0;
  for (const d of parts) {
    out.set(d, o);
    o += d.length;
  }
  return out;
}

/** zlib with stored blocks. */
export function zlibStored(bytes: Uint8Array): Uint8Array {
  const body = storedBlocks(bytes);
  const out = new Uint8Array(2 + body.length + 4);
  out.set([0x78, 0x01]);
  out.set(body, 2);
  const a = adler32(bytes);
  out.set([(a >>> 24) & 0xff, (a >>> 16) & 0xff, (a >>> 8) & 0xff, a & 0xff], 2 + body.length);
  return out;
}

/** Reads zlib of stored blocks; throws on anything else or a bad checksum. */
export function unzlibStored(bytes: Uint8Array): Uint8Array {
  const cmf = bytes[0] ?? 0;
  const flg = bytes[1] ?? 0;
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0 || flg & 0x20) throw new Error('not zlib data');
  const { data, end } = readStoredBlocks(bytes, 2);
  if (end + 4 > bytes.length) throw new Error('zlib data ends early');
  const sum = (((bytes[end] ?? 0) << 24) | ((bytes[end + 1] ?? 0) << 16) | ((bytes[end + 2] ?? 0) << 8) | (bytes[end + 3] ?? 0)) >>> 0;
  if (sum !== adler32(data)) throw new Error('bad zlib checksum');
  return data;
}
