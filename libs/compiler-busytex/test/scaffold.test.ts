import { describe, expect, it } from 'vitest';
import { compilerContract } from '@core/application/testing';
import { createBusytexCompiler } from '../src/index';

describe('compiler-busytex scaffold', () => {
  it('runs in a real browser with WebAssembly and workers', () => {
    expect(typeof WebAssembly.instantiate).toBe('function');
    expect(typeof Worker).toBe('function');
  });

  it('can reach its contract suite and its factory', () => {
    expect(typeof compilerContract).toBe('function');
    expect(typeof createBusytexCompiler).toBe('function');
  });
});
