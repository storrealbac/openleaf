// createBusytexCompiler against workers the test answers for: no engine is started and nothing is
// downloaded. The engine itself is covered by busytex.test.ts and contract.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBusytexCompiler, type TexAssetManifest } from '../src/index';
import type { FromWorker, ToWorker } from '../src/protocol';
import { files } from './support';

const MANIFEST: TexAssetManifest = {
  version: 'test',
  engine: { dir: 'engine/' },
  core: { data: 'core/core.data', loader: 'core/core.js' },
  biber: { dir: 'biber/' },
  index: 'index/texmf-index.txt.gz',
  texmf: 'texmf/',
};

/** Every worker the adapter made, oldest first. */
let workers: FakeWorker[] = [];

/** An engine worker that answers only what the test says, and nothing once it is terminated. */
class FakeWorker {
  onmessage: ((event: { data: FromWorker }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  readonly posted: ToWorker[] = [];
  terminated = false;
  constructor() {
    workers.push(this);
  }
  postMessage(message: ToWorker): void {
    if (!this.terminated) this.posted.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  send(message: FromWorker): void {
    if (!this.terminated) this.onmessage?.({ data: message });
  }
  /** The main files of the runs posted to this worker, in order. */
  runs(): string[] {
    return this.posted.flatMap((m) => (m.type === 'run' ? [m.req.mainFile] : []));
  }
  /** Ends the newest run posted to this worker. */
  answer(): void {
    const last = this.posted.filter((m) => m.type === 'run').at(-1);
    if (last?.type !== 'run') throw new Error('no run was posted');
    this.send({ type: 'result', id: last.id, reply: { exitCode: 0, log: last.req.mainFile, outputs: [], fetchedTexFiles: [], treeFetches: 0 } });
  }
}

const worker = (n: number): FakeWorker => {
  const w = workers[n];
  if (!w) throw new Error(`worker ${n} was not started`);
  return w;
};

/** Lets every promise that can settle now settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** How a promise stands: pending, or what it ended with. */
interface Watched {
  state: 'pending' | 'resolved' | 'rejected';
  value: unknown;
}
function watch(p: Promise<unknown>): Watched {
  const w: Watched = { state: 'pending', value: undefined };
  p.then(
    (value) => Object.assign(w, { state: 'resolved', value }),
    (value: unknown) => Object.assign(w, { state: 'rejected', value }),
  );
  return w;
}

const compiler = () => createBusytexCompiler({ assetsBaseUrl: 'http://assets.test/', defaultPrefetch: false });
const run = (mainFile: string) => ({ tool: 'pdflatex' as const, mainFile, files: files({ [mainFile]: 'x' }) });

beforeEach(() => {
  workers = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => MANIFEST }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('abort of a run', () => {
  it('ends the run on the engine with its worker, and the run queued behind it goes on in a fresh one', async () => {
    const c = compiler();
    const stop = new AbortController();
    const looping = watch(c.run(run('loop.tex'), { signal: stop.signal }));
    const behind = watch(c.run(run('behind.tex')));
    await settle();
    worker(0).send({ type: 'ready' });
    await settle();
    expect(worker(0).runs()).toEqual(['loop.tex']);

    const reason = new Error('stopped');
    stop.abort(reason);
    await settle();
    expect(looping).toEqual({ state: 'rejected', value: reason });
    expect(worker(0).terminated).toBe(true);
    expect(worker(1).posted.map((m) => m.type)).toEqual(['init']);
    worker(1).send({ type: 'ready' });
    await settle();
    expect(worker(1).runs()).toEqual(['behind.tex']);
    worker(1).answer();
    await settle();
    expect(behind).toMatchObject({ state: 'resolved', value: { exitCode: 0, log: 'behind.tex' } });
  });

  it('a warm-up after it starts a fresh engine', async () => {
    const c = compiler();
    const stop = new AbortController();
    const looping = watch(c.run(run('loop.tex'), { signal: stop.signal }));
    await settle();
    worker(0).send({ type: 'ready' });
    await settle();
    stop.abort();
    await settle();
    expect(looping).toMatchObject({ state: 'rejected', value: { name: 'AbortError' } });
    const warm = watch(c.warmUp());
    await settle();
    expect(warm.state).toBe('pending');
    worker(1).send({ type: 'ready' });
    await settle();
    expect(warm.state).toBe('resolved');
  });

  it('rejects a run that waits for its turn at once; it never reaches the worker, and the run before it goes on', async () => {
    const c = compiler();
    const first = watch(c.run(run('first.tex')));
    const stop = new AbortController();
    const waiting = watch(c.run(run('waiting.tex'), { signal: stop.signal }));
    const last = watch(c.run(run('last.tex')));
    await settle();
    worker(0).send({ type: 'ready' });
    await settle();
    stop.abort();
    await settle();
    expect(waiting).toMatchObject({ state: 'rejected', value: { name: 'AbortError' } });
    expect(first.state).toBe('pending');
    expect(worker(0).terminated).toBe(false);
    worker(0).answer();
    await settle();
    expect(first.state).toBe('resolved');
    expect(worker(0).runs()).toEqual(['first.tex', 'last.tex']);
    worker(0).answer();
    await settle();
    expect(last.state).toBe('resolved');
    expect(workers).toHaveLength(1);
  });

  it('while the engine loads, rejects the run at once and leaves the load alone', async () => {
    const c = compiler();
    const stop = new AbortController();
    const aborted = watch(c.run(run('early.tex'), { signal: stop.signal }));
    const warm = watch(c.warmUp());
    await settle();
    stop.abort();
    await settle();
    expect(aborted).toMatchObject({ state: 'rejected', value: { name: 'AbortError' } });
    expect(worker(0).terminated).toBe(false);
    worker(0).send({ type: 'ready' });
    await settle();
    expect(warm.state).toBe('resolved');
    expect(worker(0).runs()).toEqual([]);
  });

  it('a signal aborted before the run starts nothing; one aborted after the run ended ends nothing', async () => {
    const c = compiler();
    const stop = new AbortController();
    stop.abort();
    const never = watch(c.run(run('never.tex'), { signal: stop.signal }));
    await settle();
    expect(never).toMatchObject({ state: 'rejected', value: { name: 'AbortError' } });
    expect(workers).toHaveLength(0);

    const late = new AbortController();
    const done = watch(c.run(run('done.tex'), { signal: late.signal }));
    await settle();
    worker(0).send({ type: 'ready' });
    await settle();
    worker(0).answer();
    await settle();
    expect(done.state).toBe('resolved');
    late.abort();
    await settle();
    expect(worker(0).terminated).toBe(false);
  });
});
