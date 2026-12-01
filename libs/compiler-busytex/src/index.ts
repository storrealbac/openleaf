import { CompilerNetworkError, type CompilerPort, type ToolResult, type ToolRun } from '@core/application';
import type { EngineKind } from '@core/domain';
import generatedPrefetch from './default-prefetch.json';
import type { FromWorker, RunReply, ToWorker, WorkerConfig } from './protocol';

/** Per engine, the tree files to fetch in parallel before its runs; `version` is the asset build it was recorded on. */
export interface DefaultPrefetch {
  version: string;
  engines: Record<EngineKind, string[]>;
}

/**
 * The tree files a hello-world document reads on each engine, recorded by
 * scripts/default-prefetch.gen.ts on the asset build named by `version`. Used
 * on any build: entries the index lacks are skipped and failed downloads are
 * ignored, so a stale list costs at most a few wasted requests, never a
 * compile. The tests fail while `version` differs from the served manifest.
 */
export const DEFAULT_PREFETCH: DefaultPrefetch = generatedPrefetch;

export interface BusytexCompilerOptions {
  /** URL of the folder holding manifest.json (see the plan's TeX asset layout). May be on another origin. */
  assetsBaseUrl: string;
  /** Overrides DEFAULT_PREFETCH's lists (for tests and the generator); `false` turns the default prefetch off. */
  defaultPrefetch?: Partial<Record<EngineKind, readonly string[]>> | false;
}

/** The asset manifest, as infra/texlive writes it. All values are URLs relative to the manifest. */
export interface TexAssetManifest {
  version: string;
  engine: { dir: string };
  core: { data: string; loader: string };
  biber: { dir: string };
  index: string;
  texmf: string;
  sizes?: Record<string, { raw: number; br?: number | null }>;
}

type Progress = { loadedBytes: number; totalBytes: number | null };

/**
 * An engine load with an unfinished download that brings no byte for this long has failed: a stalled connection does
 * not always end by itself. Once everything is downloaded, starting the engine may take any time.
 */
export const LOAD_STALL_MS = 60_000;

async function loadManifest(manifestUrl: string, signal: AbortSignal): Promise<TexAssetManifest> {
  let res: Response;
  try {
    res = await fetch(manifestUrl, { cache: 'no-cache', signal }).catch((e: unknown) => {
      if (signal.aborted) throw e;
      // Offline: the copy the browser kept, as for the engine's other files, so an engine ended by Stop starts again.
      return fetch(manifestUrl, { cache: 'force-cache', signal });
    });
  } catch (e) {
    throw new CompilerNetworkError(`could not download ${manifestUrl}: ${String(e)}`);
  }
  if (!res.ok) throw new CompilerNetworkError(`could not download ${manifestUrl}: HTTP ${res.status}`);
  try {
    return (await res.json()) as TexAssetManifest;
  } catch (e) {
    // A whole answer that is not a manifest is a fault of the host, not of the connection.
    if (e instanceof SyntaxError) throw e;
    throw new CompilerNetworkError(`could not download ${manifestUrl}: ${String(e)}`);
  }
}

/** Resolves the manifest's relative URLs into what the worker needs. */
export function workerConfig(
  manifest: TexAssetManifest,
  manifestUrl: string,
  defaultPrefetch: WorkerConfig['defaultPrefetch'] = DEFAULT_PREFETCH.engines,
): WorkerConfig {
  const at = (rel: string): string => new URL(rel, manifestUrl).href;
  const engine = at(manifest.engine.dir);
  const biber = at(manifest.biber.dir);
  const config: Omit<WorkerConfig, 'progressTotals'> = {
    version: manifest.version,
    busytexJs: new URL('busytex.js', engine).href,
    busytexWasm: new URL('busytex.wasm', engine).href,
    pipelineJs: new URL('busytex_pipeline.js', engine).href,
    biberLoaderJs: new URL('busytex_biber.js', engine).href,
    coreLoader: at(manifest.core.loader),
    coreData: at(manifest.core.data),
    biberJs: new URL('biber.js', biber).href,
    biberWasm: new URL('biber.wasm', biber).href,
    biberData: new URL('biber.data', biber).href,
    indexUrl: at(manifest.index),
    texmfBase: at(manifest.texmf),
    defaultPrefetch,
  };
  // Progress totals are the raw sizes of the three large downloads, when the manifest lists them.
  const sizes = manifest.sizes ?? {};
  const bySize = new Map(Object.entries(sizes).map(([rel, s]) => [at(rel), s.raw]));
  const tracked = [config.busytexWasm, config.coreData, config.indexUrl];
  const progressTotals = tracked.every((u) => bySize.has(u))
    ? Object.fromEntries(tracked.map((u) => [u, bySize.get(u) ?? 0]))
    : null;
  return { ...config, progressTotals };
}

interface Engine {
  worker: Worker;
  ready: Promise<void>;
  progress: Set<(p: Progress) => void>;
  pending: Map<number, { resolve: (r: RunReply) => void; reject: (e: unknown) => void }>;
  failReady: (e: unknown) => void;
  /** Bytes of the load arrived: its stall time starts again, if a download is unfinished and the load has not ended. */
  alive: () => void;
  /** The load ended, well or not: its stall time is over, and what the page still downloads for it is given up. */
  endLoad: () => void;
  /** Aborted by endLoad. */
  loading: AbortSignal;
}

/** Waits for `p`, or rejects with the signal's reason as soon as it is aborted. */
function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    const over = (): void => signal.removeEventListener('abort', onAbort);
    p.then(
      (value) => {
        over();
        resolve(value);
      },
      (error: unknown) => {
        over();
        reject(error);
      },
    );
  });
}

/**
 * CompilerPort on TeXlyre's BusyTeX WebAssembly build, in a worker. One tool run
 * per `run()`: the caller owns the passes. TeX Live files come from the static
 * tree named by the manifest, through its filename index, and persist in the
 * Cache API under the manifest version.
 *
 * `fetchedTexFiles` lists every tree file the run read (fetched now, prefetched,
 * or from the persistent cache), as paths relative to the tree root, so a
 * project's saved prefetch list is complete on a new device. `treeFetches`
 * counts only the one-at-a-time downloads the engine made during the run.
 *
 * Engine runs (M4d): by default the engine goes on past errors (nonstop mode,
 * no --halt-on-error) and writes the PDF and SyncTeX data it can; the exit
 * code is still non-zero and the log holds every error. `haltOnError` stops at
 * the first error. `draft` sets graphics' draft flag once the package loads,
 * so \includegraphics draws a frame of the image's size and the image is not
 * read into the PDF (see worker.ts).
 *
 * Abort: a run on the engine is ended by terminating its worker. The next run or
 * warm-up starts a fresh one, which downloads as after a page reload (the
 * browser's caches hold the engine and the TeX files).
 *
 * Loading: a load with an unfinished download that brings no byte for
 * LOAD_STALL_MS fails with CompilerNetworkError, like one whose download fails
 * or breaks off half way; the next run or warm-up loads again from the start.
 */
export function createBusytexCompiler(opts: BusytexCompilerOptions): CompilerPort {
  const base = opts.assetsBaseUrl.endsWith('/') ? opts.assetsBaseUrl : `${opts.assetsBaseUrl}/`;
  const manifestUrl = new URL('manifest.json', new URL(base, globalThis.location?.href)).href;
  let engine: Engine | null = null;
  let disposed = false;
  let nextId = 1;
  let chain: Promise<unknown> = Promise.resolve();

  const drop = (e: Engine, reason: unknown): void => {
    e.worker.terminate();
    e.endLoad();
    e.failReady(reason);
    for (const p of e.pending.values()) p.reject(reason);
    e.pending.clear();
    if (engine === e) engine = null;
  };

  const start = (): Engine => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'busytex' });
    const progress = new Set<(p: Progress) => void>();
    const pending: Engine['pending'] = new Map();
    let resolveReady: () => void = () => {};
    let rejectReady: (e: unknown) => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    const load = new AbortController();
    let stall: ReturnType<typeof setTimeout> | undefined;
    // Unfinished downloads: the manifest or the worker's own script, until the worker tells of its first one.
    let open = 1;
    const alive = (): void => {
      clearTimeout(stall);
      if (load.signal.aborted || open === 0) return;
      stall = setTimeout(() => {
        drop(e, new CompilerNetworkError(`the engine's download stalled: nothing arrived for ${LOAD_STALL_MS / 1000} s`));
      }, LOAD_STALL_MS);
    };
    const endLoad = (): void => {
      clearTimeout(stall);
      load.abort();
    };
    const e: Engine = { worker, ready, progress, pending, failReady: (error) => rejectReady(error), alive, endLoad, loading: load.signal };
    let heard = false;
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      heard = true;
      const msg = event.data;
      switch (msg.type) {
        case 'downloads':
          open = msg.open;
          alive();
          break;
        case 'bytes':
          alive();
          break;
        case 'progress':
          alive();
          for (const fn of progress) fn({ loadedBytes: msg.loadedBytes, totalBytes: msg.totalBytes });
          break;
        case 'ready':
          endLoad();
          resolveReady();
          break;
        case 'init-failed': {
          const error = msg.kind === 'network' ? new CompilerNetworkError(msg.message) : new Error(msg.message);
          drop(e, error);
          break;
        }
        case 'result':
          pending.get(msg.id)?.resolve(msg.reply);
          pending.delete(msg.id);
          break;
        case 'run-failed': {
          const error = msg.kind === 'network' ? new CompilerNetworkError(msg.message) : new Error(msg.message);
          pending.get(msg.id)?.reject(error);
          pending.delete(msg.id);
          if (msg.broken) drop(e, error);
          break;
        }
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      // A script that did not arrive (no network, or a deploy removed it) gives an event with no message.
      const error = heard
        ? new Error(`engine worker failed: ${event.message}`)
        : new CompilerNetworkError("the engine's program could not be downloaded; reload the page", true);
      drop(e, error);
    };
    ready.catch(() => {});
    alive();
    return e;
  };

  const ensure = async (onProgress?: (p: Progress) => void): Promise<Engine> => {
    if (disposed) throw new Error('compiler disposed');
    if (!engine) {
      const e = start();
      engine = e;
      if (onProgress) e.progress.add(onProgress);
      try {
        const manifest = await loadManifest(manifestUrl, e.loading);
        e.alive();
        const defaults = opts.defaultPrefetch === false ? {} : (opts.defaultPrefetch ?? DEFAULT_PREFETCH.engines);
        const msg: ToWorker = { type: 'init', config: workerConfig(manifest, manifestUrl, defaults) };
        e.worker.postMessage(msg);
      } catch (error) {
        // When the load had failed already (stalled, or the compiler disposed), e.ready keeps that reason.
        drop(e, error);
      }
      try {
        await e.ready;
      } finally {
        if (onProgress) e.progress.delete(onProgress);
      }
      return e;
    }
    const e = engine;
    if (onProgress) e.progress.add(onProgress);
    try {
      await e.ready;
    } finally {
      if (onProgress) e.progress.delete(onProgress);
    }
    return e;
  };

  const runOnce = async (req: ToolRun, signal: AbortSignal | undefined): Promise<ToolResult> => {
    signal?.throwIfAborted();
    const e = await ensure();
    // Aborted while the engine loaded: the load goes on (others may wait for it) and the run never starts.
    signal?.throwIfAborted();
    const t0 = performance.now();
    const id = nextId++;
    const reply = await new Promise<RunReply>((resolve, reject) => {
      // While TeX runs the worker is inside one synchronous call and hears nothing: ending the run ends the worker.
      const onAbort = (): void => drop(e, signal?.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      const over = (): void => signal?.removeEventListener('abort', onAbort);
      e.pending.set(id, {
        resolve: (r) => {
          over();
          resolve(r);
        },
        reject: (error) => {
          over();
          reject(error);
        },
      });
      const msg: ToWorker = {
        type: 'run',
        id,
        req: {
          tool: req.tool,
          mainFile: req.mainFile,
          files: [...req.files],
          prefetch: [...(req.prefetch ?? [])],
          options: { haltOnError: req.options?.haltOnError === true, draft: req.options?.draft === true },
        },
      };
      e.worker.postMessage(msg);
    });
    return {
      exitCode: reply.exitCode,
      log: reply.log,
      outputs: new Map(reply.outputs),
      fetchedTexFiles: reply.fetchedTexFiles,
      treeFetches: reply.treeFetches,
      ms: performance.now() - t0,
    };
  };

  return {
    async warmUp(onProgress) {
      await ensure(onProgress);
    },
    run(req, opts) {
      // One run at a time: the engine has one file system and one heap. An aborted run settles at once for its
      // caller and gives up its turn; the runs behind it keep theirs.
      const result = chain.then(() => runOnce(req, opts?.signal));
      chain = result.catch(() => {});
      return abortable(result, opts?.signal);
    },
    dispose() {
      disposed = true;
      if (engine) drop(engine, new Error('compiler disposed'));
    },
  };
}
