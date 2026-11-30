// Task 2, Step 1: the engine measured in a module worker in headless Chromium. Both candidates
// were measured with this file (hunspell-asm 4.0.2 through a worker like wasm.worker.ts calling its
// loadModule); the figures of both are at the top of src/index.ts. Only the one chosen is kept.
// Not part of `vitest run`; run alone with
//   pnpm --filter @lib/spell-hunspell exec vitest run --config vitest.measure.config.ts
import { describe, expect, it } from 'vitest';
import { SPELL_LANGUAGES, type SpellLanguage } from '@core/application';
import { SPELL_SAMPLES } from '@core/application/testing';
import { assetsFor } from '../../src/assets';
import type { BenchRequest, BenchResult } from './protocol';

const RF1_RIGHT = ['Lebenslauf', 'Muttersprache', 'Berufserfahrung', 'Vorschau', 'finden', 'gehen'];
const NON_ASCII: Record<SpellLanguage, string[]> = {
  'en-US': ['naïve', 'café'],
  'en-GB': ['café', 'naïve'],
  es: ['niño', 'señor', 'también', 'pingüino'],
  de: ['Straße', 'größer', 'Mädchen', 'Übung'],
  fr: ['été', 'œuvre', 'cœur', 'garçon', 'être'],
};

async function bytes(url: string): Promise<ArrayBuffer> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
}

/** 10,000 words: 9,000 stems of the dictionary (spread over the file) and 1,000 of them misspelled. */
function wordsOf(dic: ArrayBuffer): string[] {
  const lines = new TextDecoder().decode(dic).split('\n').slice(1);
  const stems = lines.map((l) => l.split('/')[0]?.split('\t')[0]?.trim() ?? '').filter((w) => w.length > 1 && !/\s/.test(w));
  const out: string[] = [];
  const step = Math.max(1, Math.floor(stems.length / 9000));
  for (let k = 0; out.length < 9000; k = (k + step) % stems.length) out.push(stems[k] ?? 'x');
  for (let k = 0; k < 1000; k++) out.push(`${out[k * 9] ?? 'x'}qx`);
  return out;
}

function run(worker: Worker, req: BenchRequest): Promise<BenchResult> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<BenchResult>) => resolve(e.data);
    worker.onerror = (e) => reject(new Error(e.message || 'worker error'));
    worker.postMessage(req);
  });
}

const makers: Record<string, () => Worker> = {
  'hunspell-wasm': () => new Worker(new URL('./wasm.worker.ts', import.meta.url), { type: 'module' }),
};

describe('engine candidates', () => {
  for (const [name, make] of Object.entries(makers)) {
    for (const language of SPELL_LANGUAGES) {
      it(`${name} ${language}`, { timeout: 120_000 }, async () => {
        const a = assetsFor(language);
        const [wasm, aff, dic] = await Promise.all([bytes(a.wasm), bytes(a.aff), bytes(a.dic)]);
        const s = SPELL_SAMPLES[language];
        const probe = language === 'de' ? [...RF1_RIGHT, 'Lebenslaauf', ...NON_ASCII.de] : [...s.right, ...s.wrong, ...NON_ASCII[language]];
        const words = wordsOf(dic);
        const worker = make();
        try {
          const r = await run(worker, { wasm, aff, dic, words, probe, misspelled: [s.suggest.word] });
          console.log(
            `MEASURE ${JSON.stringify({
              engine: name,
              language,
              readyMs: Math.round(r.readyMs),
              wasmMemoryMB: r.wasmMemoryBytes === null ? null : +(r.wasmMemoryBytes / 2 ** 20).toFixed(1),
              jsHeapMB: r.jsHeapBytes === null ? null : +(r.jsHeapBytes / 2 ** 20).toFixed(1),
              checkWordsPerSecond: r.checkMs ? Math.round((words.length / r.checkMs) * 1000) : null,
              rightOf10000: r.checked,
              suggestMs: r.suggestMs?.map((x) => Math.round(x)),
              suggestions: r.suggestions,
              probe: Object.fromEntries(probe.map((w, k) => [w, r.probe?.[k]])),
              error: r.error,
            })}`,
          );
          expect(r.error).toBeUndefined();
          if (language === 'de') {
            expect(r.probe.slice(0, 6)).toEqual([true, true, true, true, true, true]);
            expect(r.probe[6]).toBe(false);
            expect(r.suggestions[0]).toContain('Lebenslauf');
          }
        } finally {
          worker.terminate();
        }
      });
    }
  }
});
