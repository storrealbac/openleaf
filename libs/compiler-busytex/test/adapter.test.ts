// createBusytexCompiler against workers the test answers for: no engine is started and nothing is
// downloaded. The engine itself is covered by busytex.test.ts and contract.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompilerNetworkError } from '@core/application';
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
  onerror: ((event: { message?: string }) => void) | null = null;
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

/** A fetch that answers nothing until it is given up. */
const hanging = (signals: AbortSignal[]) => (_url: string, init?: RequestInit) => {
  if (init?.signal) signals.push(init.signal);
  return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
};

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

describe('the engine started again while the browser is offline (engine assets, cx5)', () => {
  /** The asset host, with the browser's HTTP cache in front of it. */
  function host() {
    const h = { online: true, cached: false, asked: [] as string[] };
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const cache = init?.cache ?? 'default';
      h.asked.push(cache);
      if (!h.online && !(cache === 'force-cache' && h.cached)) throw new TypeError('Failed to fetch');
      h.cached = true;
      return { ok: true, json: async () => MANIFEST };
    });
    return h;
  }

  it('after Stop, the fresh engine loads with the manifest the browser kept', async () => {
    const h = host();
    const c = compiler();
    const stop = new AbortController();
    const looping = watch(c.run(run('loop.tex'), { signal: stop.signal }));
    await settle();
    worker(0).send({ type: 'ready' });
    await settle();
    h.online = false;
    stop.abort();
    await settle();
    expect(looping).toMatchObject({ state: 'rejected', value: { name: 'AbortError' } });

    const again = watch(c.run(run('main.tex')));
    await settle();
    expect(again.state).toBe('pending');
    expect(worker(1).posted.map((m) => m.type)).toEqual(['init']);
    worker(1).send({ type: 'ready' });
    await settle();
    worker(1).answer();
    await settle();
    expect(again.state).toBe('resolved');
    expect(h.asked).toEqual(['no-cache', 'no-cache', 'force-cache']);
  });

  it('with no manifest kept, the load fails as a network error', async () => {
    const h = host();
    h.online = false;
    const warm = watch(compiler().warmUp());
    await settle();
    expect(warm.state).toBe('rejected');
    expect(warm.value).toBeInstanceOf(CompilerNetworkError);
    expect(h.asked).toEqual(['no-cache', 'force-cache']);
  });

  it('the host is asked first: its answer is used, and an error it answers is not covered by a kept manifest', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      asked.push(init?.cache ?? 'default');
      return { ok: false, status: 503 };
    });
    const warm = watch(compiler().warmUp());
    await settle();
    expect(warm.state).toBe('rejected');
    expect(warm.value).toBeInstanceOf(CompilerNetworkError);
    expect(asked).toEqual(['no-cache']);
  });

  it('a load given up while the manifest is asked for asks no more', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', hanging(signals));
    const c = compiler();
    const warm = watch(c.warmUp());
    await settle();
    c.dispose();
    await settle();
    expect(warm.state).toBe('rejected');
    expect(signals).toHaveLength(1);
  });
});

describe('a manifest that breaks off half way', () => {
  it('fails the load as a network error, and a retry loads', async () => {
    vi.stubGlobal('fetch', async () => {
      const parts = [new TextEncoder().encode('{"version":"test","engine":{')];
      return new Response(
        new ReadableStream({
          pull(controller) {
            const part = parts.shift();
            if (part) controller.enqueue(part);
            else controller.error(new TypeError('network error'));
          },
        }),
      );
    });
    const c = compiler();
    const warm = watch(c.warmUp());
    await vi.waitFor(() => expect(warm.state).toBe('rejected'));
    expect(warm.value).toBeInstanceOf(CompilerNetworkError);
    expect(warm.value).not.toMatchObject({ appPartMissing: true });
    expect(worker(0).terminated).toBe(true);

    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => MANIFEST }));
    const retry = watch(c.warmUp());
    await settle();
    worker(1).send({ type: 'ready' });
    await settle();
    expect(retry.state).toBe('resolved');
  });

  it('a whole answer that is not a manifest is not the network’s fault', async () => {
    vi.stubGlobal('fetch', async () => new Response('<!doctype html>'));
    const warm = watch(compiler().warmUp());
    await vi.waitFor(() => expect(warm.state).toBe('rejected'));
    expect(warm.value).not.toBeInstanceOf(CompilerNetworkError);
  });
});

describe("a worker whose own script does not arrive (engine assets, cx3)", () => {
  it('fails the load as a network error for every caller that waits, also when the manifest never comes; a retry loads', async () => {
    vi.stubGlobal('fetch', hanging([]));
    const c = compiler();
    const warm = watch(c.warmUp());
    const run1 = watch(c.run(run('main.tex')));
    await settle();
    // What both browsers fire for a script that did not load: an event with no message.
    worker(0).onerror?.({});
    await settle();
    for (const w of [warm, run1]) {
      expect(w.state).toBe('rejected');
      expect(w.value).toBeInstanceOf(CompilerNetworkError);
      // Of the app itself, so after a deploy only a reloaded page has it.
      expect(w.value).toMatchObject({ appPartMissing: true });
      expect(String(w.value)).not.toContain('undefined');
    }
    expect(worker(0).terminated).toBe(true);

    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => MANIFEST }));
    const retry = watch(c.warmUp());
    await settle();
    worker(1).send({ type: 'ready' });
    await settle();
    expect(retry.state).toBe('resolved');
  });

  it('a worker that has spoken did load: its error is the engine\'s own', async () => {
    const c = compiler();
    const warm = watch(c.warmUp());
    await settle();
    worker(0).send({ type: 'downloads', open: 1 });
    worker(0).onerror?.({ message: 'out of memory' });
    await settle();
    expect(warm.state).toBe('rejected');
    expect(warm.value).not.toBeInstanceOf(CompilerNetworkError);
    expect(String(warm.value)).toContain('engine worker failed: out of memory');
  });
});

describe('an engine load whose downloads stall (compile loop, VERDICT-cx7)', () => {
  const MINUTE = 60_000;
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('fails as a network error after 60 s without a byte, for every caller that waits; a retry starts clean', async () => {
    const c = compiler();
    const first = watch(c.warmUp());
    const second = watch(c.warmUp());
    const queued = watch(c.run(run('main.tex')));
    await settle();
    expect(worker(0).posted.map((m) => m.type)).toEqual(['init']);
    await wait(MINUTE - 1);
    expect([first.state, second.state, queued.state]).toEqual(['pending', 'pending', 'pending']);
    await wait(1);
    expect([first.state, second.state, queued.state]).toEqual(['rejected', 'rejected', 'rejected']);
    for (const w of [first, second, queued]) expect(w.value).toBeInstanceOf(CompilerNetworkError);
    expect(worker(0).terminated).toBe(true);

    const seen: number[] = [];
    const retry = watch(c.warmUp((p) => seen.push(p.loadedBytes)));
    await settle();
    expect(workers).toHaveLength(2);
    expect(worker(1).posted.map((m) => m.type)).toEqual(['init']);
    // Nothing of the stalled load reaches the new one.
    worker(0).send({ type: 'ready' });
    worker(0).send({ type: 'progress', loadedBytes: 999, totalBytes: 1000 });
    await settle();
    expect(retry.state).toBe('pending');
    worker(1).send({ type: 'progress', loadedBytes: 1, totalBytes: 1000 });
    worker(1).send({ type: 'ready' });
    await settle();
    expect(retry.state).toBe('resolved');
    expect(seen).toEqual([1]);
    const ok = watch(c.run(run('main.tex')));
    await settle();
    worker(1).answer();
    await settle();
    expect(ok.state).toBe('resolved');
  });

  it('any byte starts the 60 s again: of the counted downloads, and of the others', async () => {
    const c = compiler();
    const warm = watch(c.warmUp());
    await wait(MINUTE - 1);
    worker(0).send({ type: 'progress', loadedBytes: 1, totalBytes: 1000 });
    await wait(MINUTE - 1);
    worker(0).send({ type: 'bytes' });
    await wait(MINUTE - 1);
    expect(warm.state).toBe('pending');
    await wait(1);
    expect(warm).toMatchObject({ state: 'rejected' });
    expect(warm.value).toBeInstanceOf(CompilerNetworkError);
  });

  it('counts only while a download is unfinished: after the last byte a slow device may take any time to start the engine', async () => {
    const c = compiler();
    const warm = watch(c.warmUp());
    await settle();
    worker(0).send({ type: 'downloads', open: 2 });
    worker(0).send({ type: 'progress', loadedBytes: 600, totalBytes: 1000 });
    worker(0).send({ type: 'downloads', open: 1 });
    await wait(MINUTE - 1);
    expect(warm.state).toBe('pending');
    worker(0).send({ type: 'progress', loadedBytes: 1000, totalBytes: 1000 });
    worker(0).send({ type: 'downloads', open: 0 });
    await wait(10 * MINUTE);
    expect(warm.state).toBe('pending');
    expect(worker(0).terminated).toBe(false);
    worker(0).send({ type: 'ready' });
    await settle();
    expect(warm.state).toBe('resolved');
  });

  it('a download that starts after the others finished is timed too, and any of its bytes starts the 60 s again', async () => {
    const c = compiler();
    const warm = watch(c.warmUp());
    await settle();
    worker(0).send({ type: 'downloads', open: 1 });
    worker(0).send({ type: 'downloads', open: 0 });
    await wait(10 * MINUTE);
    expect(warm.state).toBe('pending');
    worker(0).send({ type: 'downloads', open: 1 });
    await wait(MINUTE - 1);
    worker(0).send({ type: 'bytes' });
    await wait(MINUTE - 1);
    expect(warm.state).toBe('pending');
    await wait(1);
    expect(warm.state).toBe('rejected');
    expect(warm.value).toBeInstanceOf(CompilerNetworkError);
  });

  it('a manifest that never comes fails the same way, its request is given up, and a retry works', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', hanging(signals));
    const c = compiler();
    const warm = watch(c.warmUp());
    await wait(MINUTE);
    expect(warm.state).toBe('rejected');
    expect(warm.value).toBeInstanceOf(CompilerNetworkError);
    expect(signals.map((s) => s.aborted)).toEqual([true]);
    expect(worker(0).posted).toEqual([]);

    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => MANIFEST }));
    const retry = watch(c.warmUp());
    await settle();
    worker(1).send({ type: 'ready' });
    await settle();
    expect(retry.state).toBe('resolved');
  });

  it('counts only while the engine loads: a run may take any time, and a load that failed or was disposed leaves no timer', async () => {
    const c = compiler();
    const warm = watch(c.warmUp());
    await settle();
    worker(0).send({ type: 'ready' });
    await settle();
    expect(warm.state).toBe('resolved');
    const long = watch(c.run(run('long.tex')));
    await wait(10 * MINUTE);
    expect(long.state).toBe('pending');
    expect(worker(0).terminated).toBe(false);
    worker(0).answer();
    await settle();
    expect(long.state).toBe('resolved');
    expect(vi.getTimerCount()).toBe(0);

    const failing = compiler();
    const failed = watch(failing.warmUp());
    await settle();
    worker(1).send({ type: 'init-failed', kind: 'internal', message: 'no' });
    await settle();
    expect(failed.state).toBe('rejected');
    const disposed = compiler();
    const gone = watch(disposed.warmUp());
    await settle();
    disposed.dispose();
    await settle();
    expect(gone.state).toBe('rejected');
    expect(vi.getTimerCount()).toBe(0);
  });
});
