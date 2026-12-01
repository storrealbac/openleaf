const BOM = [0xef, 0xbb, 0xbf];

function head(bytes: Uint8Array, limit = 1024): string {
  const start = BOM.every((b, k) => bytes[k] === b) ? 3 : 0;
  return new TextDecoder('utf-8').decode(bytes.subarray(start, start + limit));
}

export function isWasm(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;
}

export function isDic(bytes: Uint8Array): boolean {
  const first = head(bytes, 64).split('\n', 1)[0] ?? '';
  return /^\s*\d+\s*$/.test(first);
}

export function isAff(bytes: Uint8Array): boolean {
  const text = head(bytes).trimStart();
  return text.length > 0 && !text.startsWith('<');
}
