// The engine on the page's own thread (the same module the worker loads), to look inside it:
// nothing Emscripten allocates for a call is left behind, and hostile strings are answered.
import { describe, expect, it } from 'vitest';
import createModule from 'hunspell-wasm/wasm/hunspell.js';
import { assetsFor } from '../src/assets';
import { HunspellEngine, MAX_WORD_LENGTH, fitForEngine, type HunspellModule } from '../src/engine';

async function engineFor(language: 'en-US' | 'de'): Promise<{ engine: HunspellEngine; m: HunspellModule }> {
  const a = assetsFor(language);
  const [wasm, aff, dic] = await Promise.all([a.wasm, a.aff, a.dic].map(async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer())));
  const m = (await (createModule as (arg: object) => Promise<unknown>)({ wasmBinary: wasm, print: () => undefined, printErr: () => undefined })) as HunspellModule;
  return { engine: new HunspellEngine(m, aff as Uint8Array, dic as Uint8Array), m };
}

describe('the engine', () => {
  it('frees what each call allocates: 300,000 checks and 300 suggestions leave malloc where it was', { timeout: 60_000 }, async () => {
    const { engine, m } = await engineFor('de');
    // Warm up, then see where malloc puts a block: a leak would push the next block further on.
    engine.check('Lebenslauf');
    engine.suggest('Lebenslaauf');
    const probe = (): number => {
      const p = m._malloc(64);
      m._free(p);
      return p;
    };
    const before = { at: probe(), bytes: m.HEAPU8.byteLength };
    // A leak of even 8 bytes a call would move malloc 2.4 MB on.
    for (let k = 0; k < 300_000; k++) engine.check(k % 2 === 0 ? 'Berufserfahrung' : 'Lebenslaauf');
    for (let k = 0; k < 300; k++) engine.suggest(k % 2 === 0 ? 'Lebenslaauf' : 'Vorschauu');
    expect({ at: probe(), bytes: m.HEAPU8.byteLength }).toEqual(before);
    engine.destroy();
    expect(engine.check('Lebenslauf')).toBe(false);
  });

  it('answers any string without throwing, and without giving the engine what is no word', async () => {
    const { engine } = await engineFor('en-US');
    const odd = ['', 'x'.repeat(100_000), 'a\u0000b', '‮evil', '\ud800', 'word\ud800', '😀', '   ', 'tab\tbed', 'zero​width', 'y'.repeat(MAX_WORD_LENGTH + 1)];
    for (const w of odd) {
      expect(typeof engine.check(w)).toBe('boolean');
      expect(engine.suggest(w).length).toBeLessThanOrEqual(8);
    }
    expect(odd.filter(fitForEngine)).toEqual(['😀']);
    expect(engine.check('house')).toBe(true);
  });

  it('gives at most 8 suggestions, none empty and none twice', async () => {
    const { engine } = await engineFor('en-US');
    for (const w of ['teh', 'houze', 'thier', 'recieve', 'xyzzyq']) {
      const list = engine.suggest(w);
      expect(list.length).toBeLessThanOrEqual(8);
      expect(new Set(list).size).toBe(list.length);
      expect(list.every((s) => s !== '')).toBe(true);
    }
  });
});
