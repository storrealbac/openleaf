import { SpellUnavailableError, type SpellCheckPort, type SpellChecker, type SpellLanguage } from '@core/application';
import { assetsFor, type SpellAssets } from './assets';
import { MAX_SUGGESTIONS } from './engine';
import type { FromWorker, ToWorker } from './protocol';

export { assetsFor, type SpellAssets } from './assets';
export { MISSING_NOTICES, SPELL_LICENSES, type SpellLicense } from './licenses';

export interface HunspellSpellCheckOptions {
  assets?: (language: SpellLanguage) => SpellAssets | Promise<SpellAssets>;
  createWorker?: () => Worker;
}

const defaultWorker = (): Worker => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'spell-check' });

function reasonOf(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('aborted', 'AbortError');
}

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
    if (!p) return;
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
        } catch {}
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
