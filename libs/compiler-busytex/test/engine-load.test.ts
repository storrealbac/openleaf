// How the engine's downloads end when the connection breaks in the middle of one: the adapter with its own worker, on a
// stand-in for the engine (stand-in-engine.ts). The real engine is covered by busytex.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompilerNetworkError, type CompilerPort } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { MANIFEST, standInWorker, type AssetPath, type Network } from './stand-in-engine';

let network: Network = {};
let compiler: CompilerPort;
/** Every worker the adapter started. */
let workers: Worker[] = [];

beforeEach(() => {
  network = {};
  workers = [];
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => MANIFEST }));
  const StandIn = standInWorker(() => network);
  vi.stubGlobal(
    'Worker',
    class extends StandIn {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        workers.push(this);
      }
    },
  );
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

describe('a biber download that fails (engine assets, cx4)', () => {
  it.each<[string, AssetPath, 'cut' | 'offline']>([
    ['its script has no connection', '/biber/biber.js', 'offline'],
    ['its script breaks off', '/biber/biber.js', 'cut'],
    ['its program has no connection', '/biber/biber.wasm', 'offline'],
    ['its program breaks off', '/biber/biber.wasm', 'cut'],
  ])('%s: that run fails as a network error, and the next one downloads it again', async (_what, path, how) => {
    network = { [path]: [how] };
    const first = outcome(compiler.run(BIBER));
    await expect.poll(() => first.now).toBe('network error');
    // Nothing is wrong with the engine itself: the same worker goes on.
    network = { '/core/core.data': ['offline'] };
    const second = outcome(compiler.run(BIBER));
    await expect.poll(() => second.now).toBe('done');
  });

  it.each<'cut' | 'offline'>(['cut', 'offline'])(
    'its data does not arrive (%s), so it would wait for ever: the run fails as a network error, and the one behind it runs in a fresh engine',
    async (how) => {
      network = { '/biber/biber.data': [how, how] };
      const first = outcome(compiler.run(BIBER));
      const behind = outcome(compiler.run(BIBER));
      await expect.poll(() => workers.length).toBe(1);
      network = {};
      await expect.poll(() => first.now).toBe('network error');
      await expect.poll(() => behind.now).toBe('done');
      expect(workers.length).toBe(2);
    },
  );

  it.each<'cut' | 'offline'>(['cut', 'offline'])('its data fails once (%s): biber asks for it again by itself, and the run is done', async (how) => {
    network = { '/biber/biber.data': [how] };
    const run = outcome(compiler.run(BIBER));
    await expect.poll(() => run.now).toBe('done');
    expect(workers.length).toBe(1);
  });
});
