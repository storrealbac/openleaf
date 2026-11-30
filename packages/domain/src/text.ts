import type { TextEncoding } from './types';

// fatal: invalid bytes throw instead of becoming U+FFFD. ignoreBOM: a leading
// byte order mark stays in the string, so re-encoding gives the same bytes.
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** null when the bytes are not valid UTF-8. */
export function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes);
  } catch {
    return null;
  }
}


// Not fatal: a file's encoding was decided when it came in, so decoding always succeeds.
const decoders: Record<TextEncoding, { decode(bytes: Uint8Array): string }> = {
  'utf-8': new TextDecoder('utf-8', { ignoreBOM: true }),
  'windows-1252': new TextDecoder('windows-1252'),
};
const utf8Encoder = new TextEncoder();

/** windows-1252 byte of every character it can hold (the five undefined bytes decode to C1 controls and map back to themselves). */
const CP1252_BYTES: ReadonlyMap<number, number> = (() => {
  const map = new Map<number, number>();
  const decoded = decoders['windows-1252'].decode(Uint8Array.from({ length: 256 }, (_, i) => i));
  let byte = 0;
  for (const ch of decoded) map.set(ch.codePointAt(0) ?? 0, byte++);
  return map;
})();

const REPLACEMENT = 0x3f; // '?'

export function decodeText(bytes: Uint8Array, encoding: TextEncoding): string {
  return decoders[encoding].decode(bytes);
}

/**
 * The text as bytes in `encoding`. A character the encoding cannot hold is
 * written as "?" and counted in `unencodable`; UTF-8 holds every character.
 */
export function encodeText(text: string, encoding: TextEncoding): { bytes: Uint8Array; unencodable: number } {
  if (encoding === 'utf-8') return { bytes: utf8Encoder.encode(text), unencodable: 0 };
  const out = new Uint8Array(text.length);
  let n = 0;
  let unencodable = 0;
  for (const ch of text) {
    const byte = CP1252_BYTES.get(ch.codePointAt(0) ?? -1);
    if (byte === undefined) unencodable++;
    out[n++] = byte ?? REPLACEMENT;
  }
  return { bytes: out.slice(0, n), unencodable };
}

/** Tab, line feed, carriage return. */
const ALLOWED_CONTROLS = new Set([0x09, 0x0a, 0x0d]);

/**
 * Reads the bytes of a file with a text extension: valid UTF-8 is UTF-8;
 * otherwise windows-1252 when every byte is a printable character, a tab or a
 * line break; otherwise null (the file is binary).
 */
export function decodeTextFile(bytes: Uint8Array): { text: string; encoding: TextEncoding } | null {
  const utf8 = decodeUtf8Strict(bytes);
  if (utf8 !== null) return { text: utf8, encoding: 'utf-8' };
  for (const b of bytes) {
    const control = b < 0x20 || b === 0x7f || b === 0x81 || b === 0x8d || b === 0x8f || b === 0x90 || b === 0x9d;
    if (control && !ALLOWED_CONTROLS.has(b)) return null;
  }
  return { text: decodeText(bytes, 'windows-1252'), encoding: 'windows-1252' };
}

/**
 * Fast, synchronous, not cryptographic. Two independent 32-bit multiplicative
 * hashes (cyrb53-style mixing) plus the length, so a one-byte change or a
 * length change always shows.
 */
export function fingerprint(bytes: Uint8Array): string {
  let h1 = 0xdeadbeef ^ bytes.length;
  let h2 = 0x41c6ce57 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    h1 = Math.imul(h1 ^ b, 2654435761);
    h2 = Math.imul(h2 ^ b, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${bytes.length.toString(36)}-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}
