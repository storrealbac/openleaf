import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { archiveContract } from '@core/application/testing';
import { createZipArchive } from '../src/index';

describe('archive-zip scaffold', () => {
  it('loads fflate in a real browser', () => {
    const zip = zipSync({ 'a.txt': strToU8('a') });
    expect(zip[0]).toBe(0x50);
  });

  it('can reach its contract suite and its factory', () => {
    expect(typeof archiveContract).toBe('function');
    expect(typeof createZipArchive).toBe('function');
  });
});
