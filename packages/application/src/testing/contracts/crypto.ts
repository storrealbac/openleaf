import { describe, expect, it } from 'vitest';
import { DecryptError, type CryptoPort } from '../../ports/crypto';
import { pseudoRandomBytes, registrar, utf8, type ContractOptions } from './helpers';

const C = {
  random: 'collab: randomBytes gives the length asked for, different each call',
  roundTrip: 'collab: encrypt adds a 16-byte tag and decrypt gives the plaintext back, empty and 1 MB included',
  hides: 'collab: the ciphertext does not contain the plaintext, and another nonce gives another ciphertext',
  wrongKey: 'collab: decrypt rejects with DecryptError for another key, nonce or associated data',
  tampered: 'collab: decrypt rejects with DecryptError for a changed, added or removed byte',
  views: 'collab: encrypt, decrypt, sign and verify read only the bytes of a view and change no input',
  deviceKey: 'collab: deviceKey is 32 bytes and the same on every call',
  sign: 'collab: a signature is 64 bytes and verifies with the device key, on this instance and another',
  forged: 'collab: verify is false for other bytes, another key, a changed signature and wrong lengths, and never throws',
} as const;

/** The names of the M3b cases, for `expectedFailures`. */
export const CRYPTO_COLLAB_CASES: readonly string[] = Object.values(C);

const KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const OTHER_KEY = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
const NONCE = Uint8Array.from({ length: 12 }, (_, i) => 100 + i);
const OTHER_NONCE = Uint8Array.from({ length: 12 }, (_, i) => 50 + i);
const AD = utf8('room-id|epoch-1');

/** Whether `needle` occurs in `haystack` as a run of bytes. */
function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    let j = 0;
    while (j < needle.length && haystack[i + j] === needle[j]) j++;
    if (j === needle.length) return true;
  }
  return false;
}

/** The same bytes as a view in the middle of a larger buffer. */
function view(bytes: Uint8Array): Uint8Array {
  const backing = new Uint8Array(bytes.length + 6).fill(0xee);
  backing.set(bytes, 3);
  return backing.subarray(3, 3 + bytes.length);
}

/**
 * Registers the CryptoPort contract: SHA-256 (FIPS 180-4 test vectors) and,
 * since M3b, authenticated encryption and device signatures as the port
 * describes them. Published AES-GCM and Ed25519 vectors are the WebCrypto
 * adapter's own tests, since the core's fake is not AES. Every CryptoPort
 * adapter must pass it. `factory` is called at least once per test; two calls
 * stand for two tabs or two devices, so they may or may not share a device key.
 * The M3b cases are named in CRYPTO_COLLAB_CASES; `options.expectedFailures`
 * marks those an adapter cannot pass yet.
 */
export function cryptoContract(factory: () => CryptoPort | Promise<CryptoPort>, options?: ContractOptions): void {
  describe('CryptoPort contract', () => {
    const test = registrar(it, options, CRYPTO_COLLAB_CASES);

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

    test(C.random, async () => {
      const crypto = await factory();
      const a = crypto.randomBytes(32);
      const b = crypto.randomBytes(32);
      expect(a).toBeInstanceOf(Uint8Array);
      expect(a.length).toBe(32);
      expect(crypto.randomBytes(12).length).toBe(12);
      expect(crypto.randomBytes(0).length).toBe(0);
      expect(a).not.toEqual(b);
      // Not all zero, nor one value repeated.
      expect(new Set(a).size).toBeGreaterThan(4);
    });

    test(C.roundTrip, async () => {
      const crypto = await factory();
      for (const plaintext of [new Uint8Array(0), utf8('hello, room'), pseudoRandomBytes(1_000_000, 7)]) {
        const sealed = await crypto.encrypt(KEY, NONCE, plaintext, AD);
        expect(sealed.length).toBe(plaintext.length + 16);
        expect(await crypto.decrypt(KEY, NONCE, sealed, AD)).toEqual(plaintext);
      }
      // Empty associated data is associated data too.
      const sealed = await crypto.encrypt(KEY, OTHER_NONCE, utf8('x'), new Uint8Array(0));
      expect(await crypto.decrypt(KEY, OTHER_NONCE, sealed, new Uint8Array(0))).toEqual(utf8('x'));
      await expect(crypto.decrypt(KEY, OTHER_NONCE, sealed, AD)).rejects.toBeInstanceOf(DecryptError);
    });

    test(C.hides, async () => {
      const crypto = await factory();
      const marker = utf8('MARKER-TEXT-that-must-not-reach-a-relay-0123456789');
      const plaintext = new Uint8Array([...utf8('\\section{Intro} '), ...marker, ...utf8(' more text')]);
      const a = await crypto.encrypt(KEY, NONCE, plaintext, AD);
      const b = await crypto.encrypt(KEY, OTHER_NONCE, plaintext, AD);
      expect(contains(a, marker.subarray(0, 8))).toBe(false);
      expect(contains(b, marker.subarray(0, 8))).toBe(false);
      expect(a).not.toEqual(b);
    });

    test(C.wrongKey, async () => {
      const crypto = await factory();
      const sealed = await crypto.encrypt(KEY, NONCE, utf8('secret'), AD);
      await expect(crypto.decrypt(OTHER_KEY, NONCE, sealed, AD)).rejects.toBeInstanceOf(DecryptError);
      await expect(crypto.decrypt(KEY, OTHER_NONCE, sealed, AD)).rejects.toBeInstanceOf(DecryptError);
      await expect(crypto.decrypt(KEY, NONCE, sealed, utf8('room-id|epoch-2'))).rejects.toBeInstanceOf(DecryptError);
      // Another instance with the right inputs decrypts: nothing depends on the device.
      const other = await factory();
      expect(await other.decrypt(KEY, NONCE, sealed, AD)).toEqual(utf8('secret'));
    });

    test(C.tampered, async () => {
      const crypto = await factory();
      const sealed = await crypto.encrypt(KEY, NONCE, utf8('do not change me'), AD);
      for (const index of [0, 5, sealed.length - 17, sealed.length - 16, sealed.length - 1]) {
        const changed = sealed.slice();
        changed[index] = (changed[index] ?? 0) ^ 0x01;
        await expect(crypto.decrypt(KEY, NONCE, changed, AD), `byte ${index}`).rejects.toBeInstanceOf(DecryptError);
      }
      await expect(crypto.decrypt(KEY, NONCE, sealed.subarray(0, sealed.length - 1), AD)).rejects.toBeInstanceOf(DecryptError);
      await expect(crypto.decrypt(KEY, NONCE, sealed.subarray(1), AD)).rejects.toBeInstanceOf(DecryptError);
      await expect(crypto.decrypt(KEY, NONCE, new Uint8Array([...sealed, 0]), AD)).rejects.toBeInstanceOf(DecryptError);
      await expect(crypto.decrypt(KEY, NONCE, new Uint8Array(10), AD)).rejects.toBeInstanceOf(DecryptError);
      // The original still decrypts.
      expect(await crypto.decrypt(KEY, NONCE, sealed, AD)).toEqual(utf8('do not change me'));
    });

    test(C.views, async () => {
      const crypto = await factory();
      const plaintext = utf8('view of a larger buffer');
      const sealed = await crypto.encrypt(view(KEY), view(NONCE), view(plaintext), view(AD));
      expect(await crypto.decrypt(KEY, NONCE, sealed, AD)).toEqual(plaintext);
      expect(await crypto.decrypt(view(KEY), view(NONCE), view(sealed), view(AD))).toEqual(plaintext);
      const signature = await crypto.sign(view(plaintext));
      const publicKey = await crypto.deviceKey();
      expect(await crypto.verify(publicKey, signature, plaintext)).toBe(true);
      expect(await crypto.verify(view(publicKey), view(signature), view(plaintext))).toBe(true);

      const key = KEY.slice();
      const nonce = OTHER_NONCE.slice();
      const text = plaintext.slice();
      const ad = AD.slice();
      const sealedAgain = await crypto.encrypt(key, nonce, text, ad);
      const sealedCopy = sealedAgain.slice();
      await crypto.decrypt(key, nonce, sealedAgain, ad);
      const signed = await crypto.sign(text);
      await crypto.verify(publicKey, signed, text);
      expect([key, nonce, text, ad]).toEqual([KEY, OTHER_NONCE, plaintext, AD]);
      expect(sealedAgain).toEqual(sealedCopy);
    });

    test(C.deviceKey, async () => {
      const crypto = await factory();
      const a = await crypto.deviceKey();
      const b = await crypto.deviceKey();
      expect(a).toBeInstanceOf(Uint8Array);
      expect(a.length).toBe(32);
      expect(b).toEqual(a);
      // The caller's copy is its own.
      a[0] = (a[0] ?? 0) ^ 0xff;
      expect(await crypto.deviceKey()).toEqual(b);
    });

    test(C.sign, async () => {
      const crypto = await factory();
      const bytes = utf8('update|room|epoch 1|body');
      const signature = await crypto.sign(bytes);
      expect(signature).toBeInstanceOf(Uint8Array);
      expect(signature.length).toBe(64);
      const publicKey = await crypto.deviceKey();
      expect(await crypto.verify(publicKey, signature, bytes)).toBe(true);
      const elsewhere = await factory();
      expect(await elsewhere.verify(publicKey, signature, bytes)).toBe(true);
      const big = pseudoRandomBytes(300_000, 9);
      expect(await elsewhere.verify(publicKey, await crypto.sign(big), big)).toBe(true);
    });

    test(C.forged, async () => {
      const crypto = await factory();
      const bytes = utf8('only these bytes');
      const signature = await crypto.sign(bytes);
      const publicKey = await crypto.deviceKey();
      expect(await crypto.verify(publicKey, signature, utf8('only these bytez'))).toBe(false);
      expect(await crypto.verify(publicKey, signature, new Uint8Array(0))).toBe(false);
      const otherKey = publicKey.slice();
      otherKey[0] = (otherKey[0] ?? 0) ^ 0x01;
      expect(await crypto.verify(otherKey, signature, bytes)).toBe(false);
      for (const index of [0, 31, 32, 63]) {
        const changed = signature.slice();
        changed[index] = (changed[index] ?? 0) ^ 0x01;
        expect(await crypto.verify(publicKey, changed, bytes), `signature byte ${index}`).toBe(false);
      }
      expect(await crypto.verify(publicKey, signature.subarray(0, 63), bytes)).toBe(false);
      expect(await crypto.verify(publicKey, new Uint8Array(64), bytes)).toBe(false);
      expect(await crypto.verify(publicKey.subarray(0, 31), signature, bytes)).toBe(false);
      expect(await crypto.verify(new Uint8Array(0), new Uint8Array(0), bytes)).toBe(false);
      expect(await crypto.verify(new Uint8Array(32), signature, bytes)).toBe(false);
    });
  });
}
