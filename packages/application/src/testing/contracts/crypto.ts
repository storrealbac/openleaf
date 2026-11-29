import { describe, expect, it } from 'vitest';
import type { CryptoPort } from '../../ports/crypto';
import { utf8 } from './helpers';

/**
 * Registers the CryptoPort contract (FIPS 180-4 test vectors). Every CryptoPort
 * adapter must pass it. `factory` is called once per test.
 */
export function cryptoContract(factory: () => CryptoPort | Promise<CryptoPort>): void {
  describe('CryptoPort contract', () => {
    it('hashes the empty input', async () => {
      const crypto = await factory();
      expect(await crypto.sha256Hex(new Uint8Array(0))).toBe(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      );
    });

    it('hashes "abc"', async () => {
      const crypto = await factory();
      expect(await crypto.sha256Hex(utf8('abc'))).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
    });

    it('hashes a two-block message', async () => {
      const crypto = await factory();
      expect(await crypto.sha256Hex(utf8('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      );
    });

    it('hashes one million bytes of "a"', async () => {
      const crypto = await factory();
      expect(await crypto.sha256Hex(new Uint8Array(1_000_000).fill(0x61))).toBe(
        'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
      );
    });

    it('hashes only the bytes of a view, not its whole underlying buffer', async () => {
      const crypto = await factory();
      const buffer = utf8('xxabcxx');
      expect(await crypto.sha256Hex(buffer.subarray(2, 5))).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
    });

    it('returns 64 lowercase hex characters, different for inputs one byte apart', async () => {
      const crypto = await factory();
      const a = await crypto.sha256Hex(Uint8Array.from([1, 2, 3]));
      const b = await crypto.sha256Hex(Uint8Array.from([1, 2, 4]));
      expect(a).toMatch(/^[0-9a-f]{64}$/);
      expect(b).toMatch(/^[0-9a-f]{64}$/);
      expect(a).not.toBe(b);
    });

    it('does not modify its input', async () => {
      const crypto = await factory();
      const input = Uint8Array.from([9, 8, 7, 6]);
      await crypto.sha256Hex(input);
      expect([...input]).toEqual([9, 8, 7, 6]);
    });
  });
}
