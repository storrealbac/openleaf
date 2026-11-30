import type { CryptoPort } from '@core/application';

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/**
 * The bytes the view covers, as a view WebCrypto accepts. A view on an
 * ArrayBuffer is passed through (digest reads only its window and copies it
 * before returning); a view on a SharedArrayBuffer is copied, since WebCrypto
 * rejects shared memory.
 */
function digestInput(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function notYet(): never {
  throw new Error('not implemented (M3b Task 3)');
}

/** CryptoPort on WebCrypto (crypto.subtle). */
export function createWebCrypto(): CryptoPort {
  return {
    async sha256Hex(bytes: Uint8Array): Promise<string> {
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', digestInput(bytes)));
      let out = '';
      for (const byte of digest) out += HEX[byte] ?? '';
      return out;
    },
    randomBytes: () => notYet(),
    encrypt: async () => notYet(),
    decrypt: async () => notYet(),
    deviceKey: async () => notYet(),
    sign: async () => notYet(),
    verify: async () => notYet(),
  };
}
