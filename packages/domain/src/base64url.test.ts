import { describe, expect, it } from 'vitest';
import { parseAccess } from './access';
import { fromBase64url, toBase64url } from './base64url';

describe('base64url', () => {
  it('matches RFC 4648 test vectors, without padding, in the url alphabet', () => {
    const vectors: [string, string][] = [['', ''], ['f', 'Zg'], ['fo', 'Zm8'], ['foo', 'Zm9v'], ['foob', 'Zm9vYg'], ['fooba', 'Zm9vYmE'], ['foobar', 'Zm9vYmFy']];
    for (const [plain, encoded] of vectors) {
      expect(toBase64url(new TextEncoder().encode(plain))).toBe(encoded);
      expect(fromBase64url(encoded)).toEqual(new TextEncoder().encode(plain));
    }
    expect(toBase64url(Uint8Array.from([0xfb, 0xff]))).toBe('-_8');
  });

  it('round-trips every length up to 40, and 32 bytes give a key parseAccess accepts', () => {
    for (let n = 0; n <= 40; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 97 + n * 13) & 0xff);
      expect(fromBase64url(toBase64url(bytes))).toEqual(bytes);
    }
    const key = toBase64url(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
    const roomId = toBase64url(Uint8Array.from({ length: 24 }, (_, i) => i * 7));
    expect(roomId).toHaveLength(32);
    expect(parseAccess({ roomId, roomKey: key, epoch: 1, editors: [], removed: [] })).not.toBeNull();
  });

  it('refuses bad characters, bad lengths and set spare bits', () => {
    expect(fromBase64url('Zm9v+')).toBeNull();
    expect(fromBase64url('Zm9v=')).toBeNull();
    expect(fromBase64url('Z')).toBeNull();
    expect(fromBase64url('Zh')).toBeNull();
  });
});
