import { describe, expect, it } from 'vitest';
import { cryptoContract } from '@core/application/testing';
import { createWebCrypto } from '../src/index';

describe('crypto-web scaffold', () => {
  it('runs in a real browser with crypto.subtle', () => {
    expect(typeof crypto.subtle.digest).toBe('function');
  });

  it('can reach its contract suite and its factory', () => {
    expect(typeof cryptoContract).toBe('function');
    expect(typeof createWebCrypto).toBe('function');
  });
});
