// Whether the bytes fetched are the files they should be. The app is a single-page site: its host
// answers an unknown path with index.html and status 200, so a tab left open across a deploy, asking
// for hashed files that no longer exist, gets a page instead. That must not reach Hunspell.

const BOM = [0xef, 0xbb, 0xbf];

/** The text at the start of `bytes` (at most `limit` bytes), without a UTF-8 byte order mark. */
function head(bytes: Uint8Array, limit = 1024): string {
  const start = BOM.every((b, k) => bytes[k] === b) ? 3 : 0;
  return new TextDecoder('utf-8').decode(bytes.subarray(start, start + limit));
}

/** A WebAssembly module starts with \0asm. */
export function isWasm(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;
}

/** A Hunspell .dic starts with a line that holds its word count, a whole number. */
export function isDic(bytes: Uint8Array): boolean {
  const first = head(bytes, 64).split('\n', 1)[0] ?? '';
  return /^\s*\d+\s*$/.test(first);
}

/**
 * A Hunspell .aff is lines of keywords (SET, FLAG, PFX…) and `#` comments. One whose first
 * character that is not white space is `<` is a markup page (`<!doctype html>`, `<html>`, `<?xml`),
 * whatever its letter case, byte order mark or leading blank lines. An empty file is refused too.
 */
export function isAff(bytes: Uint8Array): boolean {
  const text = head(bytes).trimStart();
  return text.length > 0 && !text.startsWith('<');
}
