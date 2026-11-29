/** null when the bytes are not valid UTF-8. */
export function decodeUtf8Strict(bytes: Uint8Array): string | null {
  void bytes;
  throw new Error('not implemented');
}

/** Fast, synchronous, not cryptographic. */
export function fingerprint(bytes: Uint8Array): string {
  void bytes;
  throw new Error('not implemented');
}
