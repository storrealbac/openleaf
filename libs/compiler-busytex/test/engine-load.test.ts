// How the engine's downloads end when the connection breaks in the middle of one: the adapter with its own worker, on a
// stand-in for the engine (stand-in-engine.ts). The real engine is covered by busytex.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompilerNetworkError, type CompilerPort } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { MANIFEST, standInWorker, type AssetPath, type Network } from './stand-in-engine';

let network: Network = {};
let compiler: CompilerPort;

beforeEach(() => {
  network = {};
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => MANIFEST }));
  vi.stubGlobal('Worker', standInWorker(() => network));
  compiler = createBusytexCompiler({ assetsBaseUrl: 'http://assets.test/', defaultPrefetch: false });
});
afterEach(() => {
  compiler.dispose();
  vi.unstubAllGlobals();
});

/** How a promise stands, with a network failure told from any other. */
function outcome(p: Promise<unknown>): { now: unknown } {
  const o: { now: unknown } = { now: 'pending' };
  p.then(
    () => (o.now = 'done'),
    (error: unknown) => (o.now = error instanceof CompilerNetworkError ? 'network error' : error),
  );
  return o;
}

const BIBER = { tool: 'biber' as const, mainFile: 'main.tex', files: new Map<string, Uint8Array>() };

describe('an engine download that breaks off half way (engine assets, cx1 and cx2)', () => {
  it('a load with nothing broken is done', async () => {
    const warm = outcome(compiler.warmUp());
    await expect.poll(() => warm.now).toBe('done');
  });

  it.each<[string, AssetPath]>([
    ['the core bundle', '/core/core.data'],
    ['the engine', '/engine/busytex.wasm'],
    ['a script of the engine', '/engine/busytex.js'],
    ['a loader script', '/engine/busytex_pipeline.js'],
    ['the index', '/index/texmf-index.txt'],
  ])('%s: the load fails as a network error, and the next one loads', async (_what, path) => {
    network = { [path]: ['cut'] };
    const warm = outcome(compiler.warmUp());
    await expect.poll(() => warm.now).toBe('network error');

    network = {};
    const again = outcome(compiler.warmUp());
    await expect.poll(() => again.now).toBe('done');
  });

  it('a compile stopped during such a load: the load still fails, and the next compile starts a fresh engine', async () => {
    network = { '/core/core.data': ['cut'] };
    const stop = new AbortController();
    const stopped = outcome(compiler.run(BIBER, { signal: stop.signal }));
    const load = outcome(compiler.warmUp());
    stop.abort();
    await expect.poll(() => stopped.now).toMatchObject({ name: 'AbortError' });
    await expect.poll(() => load.now).toBe('network error');

    network = {};
    const next = outcome(compiler.run(BIBER));
    await expect.poll(() => next.now).toBe('done');
  });
});
