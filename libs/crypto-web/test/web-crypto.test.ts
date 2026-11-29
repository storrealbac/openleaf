import { describe, expect, it } from 'vitest';
import { sha256Hex } from '@core/application/testing';
import { createWebCrypto } from '../src/index';

describe('createWebCrypto', () => {
  it('agrees with the reference SHA-256 on a view in the middle of a larger buffer', async () => {
    const backing = Uint8Array.from({ length: 10_000 }, (_, i) => (i * 31 + 7) & 0xff);
    const view = backing.subarray(1234, 8765);
    expect(await createWebCrypto().sha256Hex(view)).toBe(sha256Hex(view.slice()));
  });

  // SharedArrayBuffer exists only on cross-origin-isolated pages; skipped elsewhere.
  it.skipIf(typeof SharedArrayBuffer === 'undefined')('hashes a view on a SharedArrayBuffer, which WebCrypto refuses directly', async () => {
    const shared = new Uint8Array(new SharedArrayBuffer(8));
    shared.set([0, 0, 0x61, 0x62, 0x63, 0, 0, 0]);
    expect(await createWebCrypto().sha256Hex(shared.subarray(2, 5))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
