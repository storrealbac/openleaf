import createModule from 'hunspell-wasm/wasm/hunspell.js';
import type { SpellAssets } from './assets';
import { HunspellEngine, type HunspellModule } from './engine';
import type { FromWorker, ToWorker } from './protocol';
import { isAff, isDic, isWasm } from './validate';

const post = (message: FromWorker): void => self.postMessage(message);

let engine: HunspellEngine | null = null;

interface Download {
  loaded: number;
  total: number | null;
}

async function fetchAll(urls: readonly string[]): Promise<Uint8Array[]> {
  const state: Download[] = urls.map(() => ({ loaded: 0, total: null }));
  let lastLoaded = -1;
  const report = (): void => {
    const loaded = state.reduce((n, s) => n + s.loaded, 0);
    if (loaded === lastLoaded) return;
    lastLoaded = loaded;
    const total = state.every((s) => s.total !== null) ? state.reduce((n, s) => n + (s.total ?? 0), 0) : null;
    post({ type: 'progress', loaded, total: total !== null && total >= loaded ? total : null });
  };
  const one = async (url: string, s: Download): Promise<Uint8Array> => {
    const response = await fetch(url, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(`${response.status} for a spell check file`);
    const length = Number(response.headers.get('content-length'));
    if (Number.isFinite(length) && length > 0 && !response.headers.get('content-encoding')) s.total = length;
    if (!response.body) {
      const all = new Uint8Array(await response.arrayBuffer());
      s.loaded = all.length;
      report();
      return all;
    }
    const chunks: Uint8Array[] = [];
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      s.loaded += value.length;
      report();
    }
    const all = new Uint8Array(s.loaded);
    let at = 0;
    for (const c of chunks) {
      all.set(c, at);
      at += c.length;
    }
    return all;
  };
  return Promise.all(urls.map((url, k) => one(url, state[k] as Download)));
}

async function load(assets: SpellAssets): Promise<void> {
  if (typeof WebAssembly !== 'object') throw new Error('this browser has no WebAssembly');
  const [wasm, aff, dic] = (await fetchAll([assets.wasm, assets.aff, assets.dic])) as [Uint8Array, Uint8Array, Uint8Array];
  if (!isWasm(wasm)) throw new Error('the engine file is not WebAssembly');
  if (!isAff(aff)) throw new Error('the .aff file is not an affix file');
  if (!isDic(dic)) throw new Error('the .dic file does not start with its word count');
  const create = createModule as (moduleArg: object) => Promise<unknown>;
  const m = (await create({ wasmBinary: wasm, print: () => undefined, printErr: () => undefined })) as HunspellModule;
  engine = new HunspellEngine(m, aff, dic);
}

function answer(message: Extract<ToWorker, { type: 'check' | 'suggest' }>): void {
  try {
    if (!engine) throw new Error('the dictionary is not loaded');
    const e = engine;
    const value = message.type === 'check' ? message.words.map((w) => (typeof w === 'string' ? e.check(w) : false)) : e.suggest(String(message.word));
    post({ type: 'answer', id: message.id, value });
  } catch (error) {
    post({ type: 'error', id: message.id, message: error instanceof Error ? error.message : String(error) });
  }
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'load') {
    load(message.assets).then(
      () => post({ type: 'ready' }),
      (error: unknown) => post({ type: 'failed', message: error instanceof Error ? error.message : String(error) }),
    );
  } else {
    answer(message);
  }
};
