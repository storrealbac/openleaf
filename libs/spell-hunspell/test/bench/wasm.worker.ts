// Candidate 1: hunspell-wasm 0.3.0, through src/engine.ts on its Emscripten module.
import createModule from 'hunspell-wasm/wasm/hunspell.js';
import { HunspellEngine, type HunspellModule } from '../../src/engine';
import { captureWasmMemory, jsHeap } from './capture-memory';
import type { BenchRequest, BenchResult } from './protocol';

const memory = captureWasmMemory();

self.onmessage = async (e: MessageEvent<BenchRequest>) => {
  const r = e.data;
  try {
    const t0 = performance.now();
    const m = (await (createModule as (arg: object) => Promise<unknown>)({ wasmBinary: r.wasm })) as HunspellModule;
    const engine = new HunspellEngine(m, new Uint8Array(r.aff), new Uint8Array(r.dic));
    const readyMs = performance.now() - t0;
    const wasmMemoryBytes = memory();
    const jsHeapBytes = jsHeap();
    const t1 = performance.now();
    let right = 0;
    for (const w of r.words) if (engine.check(w)) right++;
    const checkMs = performance.now() - t1;
    const probe = r.probe.map((w) => engine.check(w));
    const suggestMs: number[] = [];
    const suggestions: string[][] = [];
    for (const w of r.misspelled) {
      const t = performance.now();
      suggestions.push(engine.suggest(w));
      suggestMs.push(performance.now() - t);
    }
    const result: BenchResult = { readyMs, wasmMemoryBytes, jsHeapBytes, checkMs, checked: right, probe, suggestMs, suggestions };
    self.postMessage(result);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
