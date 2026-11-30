import { describe, expect, it } from 'vitest';
import { decodeText, decodeTextFile, decodeUtf8Strict, encodeText, fingerprint } from './text';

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

/** Every byte that windows-1252 maps to a printable character. */
const PRINTABLE_1252 = Uint8Array.from(
  Array.from({ length: 256 }, (_, i) => i).filter((i) => i >= 0x20 && i !== 0x7f && ![0x81, 0x8d, 0x8f, 0x90, 0x9d].includes(i)),
);

describe('decodeText and encodeText', () => {
  it('round-trips every printable windows-1252 byte exactly', () => {
    const text = decodeText(PRINTABLE_1252, 'windows-1252');
    expect(text).toContain('é');
    expect(text).toContain('€'); // 0x80
    expect(text).toContain('Œ'); // 0x8C
    expect(encodeText(text, 'windows-1252')).toEqual({ bytes: PRINTABLE_1252, unencodable: 0 });
  });

  it('round-trips UTF-8, keeping a byte order mark', () => {
    const input = bytes(0xef, 0xbb, 0xbf, ...new TextEncoder().encode('Grüße 你好 🎉\r\n'));
    const text = decodeText(input, 'utf-8');
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(encodeText(text, 'utf-8')).toEqual({ bytes: input, unencodable: 0 });
  });

  it('replaces characters windows-1252 cannot hold with "?" and counts them', () => {
    const { bytes, unencodable } = encodeText('café 你好 🎉!', 'windows-1252');
    expect(unencodable).toBe(3);
    expect([...bytes]).toEqual([0x63, 0x61, 0x66, 0xe9, 0x20, 0x3f, 0x3f, 0x20, 0x3f, 0x21]);
  });
});

describe('decodeTextFile', () => {
  it('reads valid UTF-8 as UTF-8', () => {
    expect(decodeTextFile(new TextEncoder().encode('café'))).toEqual({ text: 'café', encoding: 'utf-8' });
  });

  it('reads Latin-1 text with tabs and line breaks as windows-1252', () => {
    expect(decodeTextFile(bytes(0x63, 0x61, 0x66, 0xe9, 0x09, 0x0d, 0x0a))).toEqual({ text: 'café\t\r\n', encoding: 'windows-1252' });
  });

  it('refuses bytes that are not printable in windows-1252', () => {
    expect(decodeTextFile(bytes(0xe9, 0x00))).toBeNull(); // NUL
    expect(decodeTextFile(bytes(0xe9, 0x81))).toBeNull(); // undefined in windows-1252
    expect(decodeTextFile(bytes(0xe9, 0x1b))).toBeNull(); // ESC
    expect(decodeTextFile(bytes(0xe9, 0x7f))).toBeNull(); // DEL
    expect(decodeTextFile(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBeNull(); // a PNG header
  });
});
