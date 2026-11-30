// How long one German check of a long compound takes (on the page's thread, the engine alone).
import { it } from 'vitest';
import createModule from 'hunspell-wasm/wasm/hunspell.js';
import { assetsFor } from '../../src/assets';
import { HunspellEngine, type HunspellModule } from '../../src/engine';

it('German long compounds', { timeout: 300_000 }, async () => {
  const a = assetsFor('de');
  const [wasm, aff, dic] = await Promise.all([a.wasm, a.aff, a.dic].map(async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer())));
  const m = (await (createModule as (arg: object) => Promise<unknown>)({ wasmBinary: wasm, print: () => undefined, printErr: () => undefined })) as HunspellModule;
  const e = new HunspellEngine(m, aff as Uint8Array, dic as Uint8Array);
  const words = ['Berufserfahrung', 'Lebenslaauf', 'Donaudampfschiff', 'Donaudampfschifffahrt', 'Donaudampfschifffahrtsgesellschaft', 'Donaudampfschifffahrtsgesellschaftskapitän', 'Xyzqwertzuiopasdfghjklyxcvbnm'];
  for (const w of words) {
    const t = performance.now();
    const ok = e.check(w);
    const checkMs = performance.now() - t;
    const t2 = performance.now();
    const s = w.length < 25 ? e.suggest(w) : [];
    console.log(`COMPOUND ${w} ${ok} check ${checkMs.toFixed(1)} ms; suggest ${(performance.now() - t2).toFixed(1)} ms ${s.slice(0, 3).join(',')}`);
  }
});
