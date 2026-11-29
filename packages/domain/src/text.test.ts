import { describe, expect, it } from 'vitest';
import { decodeUtf8Strict, fingerprint } from './text';

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('decodeUtf8Strict', () => {
  it('decodes valid UTF-8', () => {
    expect(decodeUtf8Strict(new TextEncoder().encode('héllo 你好'))).toBe('héllo 你好');
  });

  it('returns null for a Latin-1 é (0xE9)', () => {
    expect(decodeUtf8Strict(bytes(0xe9))).toBeNull();
    expect(decodeUtf8Strict(bytes(0x63, 0x61, 0x66, 0xe9))).toBeNull();
  });

  it('returns null for a truncated multi-byte sequence', () => {
    expect(decodeUtf8Strict(bytes(0xe4, 0xbd))).toBeNull();
  });

  it('keeps a byte order mark, so the bytes survive a round trip', () => {
    const withBom = bytes(0xef, 0xbb, 0xbf, 0x61);
    const decoded = decodeUtf8Strict(withBom);
    expect(decoded).toBe('﻿a');
    expect(new TextEncoder().encode(decoded ?? '')).toEqual(withBom);
  });

  it('decodes empty input', () => {
    expect(decodeUtf8Strict(new Uint8Array())).toBe('');
  });
});

describe('fingerprint', () => {
  it('is stable for equal input', () => {
    expect(fingerprint(bytes(1, 2, 3))).toBe(fingerprint(bytes(1, 2, 3)));
  });

  it('differs for inputs differing in one byte', () => {
    const a = new Uint8Array(4096).fill(7);
    const b = a.slice();
    b[2000] = 8;
    expect(fingerprint(a)).not.toBe(fingerprint(b));
  });

  it('differs for inputs differing only in length', () => {
    expect(fingerprint(new Uint8Array(3))).not.toBe(fingerprint(new Uint8Array(4)));
    expect(fingerprint(new Uint8Array())).not.toBe(fingerprint(new Uint8Array(1)));
  });

  it('returns a string', () => {
    expect(typeof fingerprint(bytes(0))).toBe('string');
  });
});
