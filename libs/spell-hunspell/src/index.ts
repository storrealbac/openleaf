/**
 * SpellCheckPort on Hunspell compiled to WebAssembly, in a module Web Worker (M4f, Task 2).
 * Plan: docs/superpowers/plans/2026-11-30-m4f-spell-check.md.
 *
 * Engine: `hunspell-wasm` 0.3.0 (Rotem Dan; Hunspell under MPL-1.1 / GPL-2.0+ / LGPL-2.1+), its
 * Emscripten module called directly (src/engine.ts). Chosen over `hunspell-asm` 4.0.2 by measuring
 * both on 2026-11-30, in a module worker in headless Chromium (Playwright 1.65.1), dictionaries and
 * engine already in memory, one run each (test/bench/engines.measure.ts):
 *
 *   ready = instantiate the module + load the dictionary; memory = the module's WebAssembly memory
 *   after loading (read from its Memory object; Chromium gives no JS heap figure in a worker);
 *   check = 10,000 words (9,000 stems of the dictionary, 1,000 misspelled); suggest = one call.
 *
 *   hunspell-wasm 0.3.0 (chosen)        ready   memory    check words/s   suggest
 *     en-US  (teh)                       25 ms   17.4 MB   ~560,000        10 ms
 *     en-GB  (colourr)                   26 ms   17.4 MB   ~580,000        19 ms
 *     es     (casaa)                     38 ms   17.4 MB   ~810,000        13 ms
 *     de     (Lebenslaauf)               31 ms   17.4 MB   ~220,000        46 ms
 *     fr     (maisonn)                   44 ms   17.4 MB   ~450,000         1 ms
 *   hunspell-asm 4.0.2 (CommonJS build; its ES module build does not run in a browser)
 *     en-US                              33 ms   16.0 MB   ~850,000        11 ms
 *     en-GB                              34 ms   16.0 MB   ~770,000        22 ms
 *     es                                 48 ms   16.0 MB   ~910,000        20 ms
 *     de                                 45 ms   16.0 MB   ~320,000        49 ms
 *     fr                                 58 ms   16.0 MB   ~550,000        18 ms
 *
 *   German compounds cost more (test/bench/compounds.measure.ts, hunspell-wasm): one check of
 *   Berufserfahrung 2 ms, Donaudampfschifffahrtsgesellschaft 7 ms; one suggest for
 *   Donaudampfschifffahrt 100 ms. The stems above are mostly short words.
 *
 *   Both pass Review Focus 1 (Lebenslauf, Muttersprache, Berufserfahrung, Vorschau, finden, gehen
 *   right; Lebenslaauf wrong, with Lebenslauf first among its suggestions).
 *   Why hunspell-wasm: its ES module glue runs unchanged in a module worker. hunspell-asm's `module`
 *   entry throws in a browser ("runtimeModule is not a function": it namespace-imports a CommonJS
 *   file), so it works only through a bundler's CommonJS conversion and its `browser` field, with
 *   three more runtime packages (emscripten-wasm-loader, nanoid 2, getroot); it carries its
 *   `.wasm` as base64 inside its JavaScript (no streaming compile, the bytes held twice while
 *   loading) and Emscripten's IndexedDB file system helpers (never called, but there); its Hunspell
 *   is a January 2020 snapshot and the package has not changed since 2022, while words reach the
 *   engine from files other people wrote. hunspell-asm is smaller (Brotli 225 KB against 281 KB) and
 *   checks faster; both are far faster than a page needs (a screen holds a few hundred words).
 *
 * Bytes (scripts/sizes.mjs; gzip -9 and Brotli 11 by Node's zlib):
 *
 *   file                        raw          gzip      Brotli
 *   hunspell.wasm               811,567     436,738   264,396
 *   hunspell.js (glue)           67,406      18,321    16,296   (bundled into the worker's chunk)
 *   en-US  index.aff + .dic   3,086 + 551,762     997 + 193,142     868 + 165,910
 *   en-GB  index.aff + .dic   3,086 + 552,106     997 + 193,113     868 + 165,801
 *   es     index.aff + .dic 167,135 + 706,202  25,632 + 207,437  18,743 + 177,655
 *   de     index.aff + .dic  19,199 + 1,118,194 4,412 + 334,258   3,489 + 265,638
 *   fr     index.aff + .dic 199,870 + 1,229,133 23,622 + 315,548  18,475 + 268,358
 *
 * Behaviour:
 * - open() makes a worker for that language, which fetches the engine and that language's two
 *   files (src/assets.ts) from the page's origin and nothing else. Every open has its own worker
 *   (the session opens one language at a time); close() terminates it, which frees the module's
 *   memory, and rejects what was waiting. A worker that dies rejects its pending calls and every
 *   later one; the next open() makes a new worker.
 * - No WebAssembly or no Worker, a file that cannot be fetched, a dictionary Hunspell refuses:
 *   open() rejects with SpellUnavailableError. So does a file whose bytes are not what it should be
 *   (src/validate.ts): the single-page host answers a hashed file that a deploy removed with
 *   index.html and status 200, and that page never reaches Hunspell.
 * - Suggestions use the plain apostrophe the caller writes: the French `.aff` turns ' into ’ on
 *   output, so ’ and ʼ are made ' (a duplicate this makes is dropped, the order kept).
 * - `signal`: aborting an open terminates its worker and rejects with the signal's reason; aborting
 *   a check or a suggest rejects that call with the reason (its answer, when it comes, is dropped);
 *   later calls work. Answers come back in the order of the words given; calls are answered in the
 *   order made.
 * - Any string is answered: a word that is empty, longer than 100 UTF-16 units, or holds white
 *   space, a control or format character or half a surrogate pair is answered false, with no
 *   suggestions, without reaching the engine.
 */
import { SpellUnavailableError, type SpellCheckPort, type SpellChecker, type SpellLanguage } from '@core/application';
import { assetsFor, type SpellAssets } from './assets';
import { MAX_SUGGESTIONS } from './engine';
import type { FromWorker, ToWorker } from './protocol';

export { assetsFor, type SpellAssets } from './assets';
export { MISSING_NOTICES, SPELL_LICENSES, type SpellLicense } from './licenses';

export interface HunspellSpellCheckOptions {
  /** The files of a language. Default: the ones this package puts in the build. */
  assets?: (language: SpellLanguage) => SpellAssets | Promise<SpellAssets>;
  /** Makes a worker. Default: this package's worker.ts as a module worker. */
  createWorker?: () => Worker;
}

const defaultWorker = (): Worker => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'spell-check' });

function reasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('aborted', 'AbortError');
}

/** Waits for `p`, or rejects with the signal's reason when it is aborted first. */
function abortable<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(reasonOf(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(reasonOf(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

interface Pending {
  resolve(value: boolean[] | string[]): void;
  reject(error: unknown): void;
}

class HunspellChecker implements SpellChecker {
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private gone: Error | null = null;

  constructor(
    readonly language: SpellLanguage,
    private readonly worker: Worker,
  ) {
    worker.onmessage = (event: MessageEvent<FromWorker>) => this.receive(event.data);
    worker.onerror = (event) => {
      event.preventDefault();
      this.end(new Error(`the spell check worker stopped: ${event.message || 'unknown error'}`));
    };
    worker.onmessageerror = () => this.end(new Error('the spell check worker sent a message that could not be read'));
  }

  check(words: readonly string[], opts?: { signal?: AbortSignal }): Promise<readonly boolean[]> {
    if (this.gone) return Promise.reject(this.gone);
    if (opts?.signal?.aborted) return Promise.reject(reasonOf(opts.signal));
    if (words.length === 0) return Promise.resolve(Object.freeze([]));
    return this.call((id) => ({ type: 'check', id, words: [...words] }), opts?.signal) as Promise<boolean[]>;
  }

  async suggest(word: string, opts?: { signal?: AbortSignal }): Promise<readonly string[]> {
    if (this.gone) throw this.gone;
    if (opts?.signal?.aborted) throw reasonOf(opts.signal);
    const list = (await this.call((id) => ({ type: 'suggest', id, word }), opts?.signal)) as unknown[];
    return list.filter((s): s is string => typeof s === 'string' && s !== '').slice(0, MAX_SUGGESTIONS);
  }

  close(): void {
    this.end(new Error('the spell checker is closed'));
  }

  private call(make: (id: number) => ToWorker, signal: AbortSignal | undefined): Promise<boolean[] | string[]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        if (this.pending.delete(id)) reject(reasonOf(signal as AbortSignal));
      };
      const settle = (): void => signal?.removeEventListener('abort', onAbort);
      this.pending.set(id, {
        resolve: (v) => {
          settle();
          resolve(v);
        },
        reject: (e) => {
          settle();
          reject(e);
        },
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      this.worker.postMessage(make(id));
    });
  }

  private receive(message: FromWorker): void {
    if (message.type !== 'answer' && message.type !== 'error') return;
    const p = this.pending.get(message.id);
    if (!p) return; // cancelled: its answer is dropped
    this.pending.delete(message.id);
    if (message.type === 'answer') p.resolve(message.value);
    else p.reject(new Error(message.message));
  }

  private end(error: Error): void {
    if (this.gone) return;
    this.gone = error;
    this.worker.terminate();
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.reject(error);
  }
}

/** Starts a worker and loads one language into it; rejects with SpellUnavailableError, or the signal's reason. */
function load(
  language: SpellLanguage,
  worker: Worker,
  assets: SpellAssets,
  signal: AbortSignal | undefined,
  onProgress: ((p: { loaded: number; total: number | null }) => void) | undefined,
): Promise<SpellChecker> {
  return new Promise<SpellChecker>((resolve, reject) => {
    let loaded = 0;
    const finish = (): void => {
      signal?.removeEventListener('abort', onAbort);
      worker.onmessage = null;
      worker.onerror = null;
    };
    const fail = (error: unknown): void => {
      finish();
      worker.terminate();
      reject(error);
    };
    const onAbort = (): void => fail(reasonOf(signal as AbortSignal));
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      fail(new SpellUnavailableError(`the spell check worker could not start: ${event.message || 'unknown error'}`));
    };
    worker.onmessage = (event: MessageEvent<FromWorker>) => {
      const m = event.data;
      if (m.type === 'progress') {
        if (m.loaded < loaded) return;
        loaded = m.loaded;
        try {
          onProgress?.({ loaded: m.loaded, total: m.total !== null && m.total >= m.loaded ? m.total : null });
        } catch {
          // a listener's error is not the load's
        }
      } else if (m.type === 'ready') {
        finish();
        resolve(new HunspellChecker(language, worker));
      } else if (m.type === 'failed') {
        fail(new SpellUnavailableError(`spell check for ${language} could not be loaded: ${m.message}`));
      }
    };
    const message: ToWorker = { type: 'load', assets };
    worker.postMessage(message);
  });
}

export function createHunspellSpellCheck(options: HunspellSpellCheckOptions = {}): SpellCheckPort {
  const assets = options.assets ?? ((language: SpellLanguage) => assetsFor(language));
  const createWorker = options.createWorker ?? defaultWorker;
  return {
    async open(language, opts) {
      const signal = opts?.signal;
      if (signal?.aborted) throw reasonOf(signal);
      if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') throw new SpellUnavailableError('this browser has no WebAssembly or no Web Workers');
      let files: SpellAssets;
      try {
        files = await abortable(Promise.resolve().then(() => assets(language)), signal);
      } catch (error) {
        if (signal?.aborted) throw reasonOf(signal);
        throw new SpellUnavailableError(`spell check for ${language} could not be found: ${String(error)}`);
      }
      if (signal?.aborted) throw reasonOf(signal);
      let worker: Worker;
      try {
        worker = createWorker();
      } catch (error) {
        throw new SpellUnavailableError(`the spell check worker could not start: ${String(error)}`);
      }
      return load(language, worker, files, signal, opts?.onProgress);
    },
  };
}
