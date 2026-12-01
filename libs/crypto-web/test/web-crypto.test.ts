import { describe, expect, it } from 'vitest';
import { createWebCrypto } from '../src/index';

describe('createWebCrypto', () => {
  // SharedArrayBuffer exists only on cross-origin-isolated pages; skipped elsewhere.
  it.skipIf(typeof SharedArrayBuffer === 'undefined')('hashes a view on a SharedArrayBuffer, which WebCrypto refuses directly', async () => {
    const shared = new Uint8Array(new SharedArrayBuffer(8));
    shared.set([0, 0, 0x61, 0x62, 0x63, 0, 0, 0]);
    expect(await createWebCrypto().sha256Hex(shared.subarray(2, 5))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
