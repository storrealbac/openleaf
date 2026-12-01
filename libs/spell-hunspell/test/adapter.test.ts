// The adapter beyond the contract: encodings, order, cancel, closing, a worker that dies, a
// failed download, no WebAssembly, progress in bytes. Real engine, real dictionaries, real workers.
import { afterEach, describe, expect, it } from 'vitest';
import { SpellUnavailableError, type SpellChecker } from '@core/application';
import { assetsFor, createHunspellSpellCheck } from '../src/index';
import { deadUrl } from './harness';

const open: SpellChecker[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('the Hunspell adapter', () => {
  it('Review Focus 1: German compounds and inflections pass, Lebenslaauf fails and gets Lebenslauf first', async () => {
    const de = await createHunspellSpellCheck().open('de');
    open.push(de);
    expect(await de.check(['Lebenslauf', 'Muttersprache', 'Berufserfahrung', 'Vorschau', 'finden', 'gehen', 'Lebenslaauf'])).toEqual([true, true, true, true, true, true, false]);
    expect((await de.suggest('Lebenslaauf'))[0]).toBe('Lebenslauf');
  });

  it('non-ASCII letters reach the engine and come back intact, in every language', async () => {
    const port = createHunspellSpellCheck();
    const cases = [
      // dictionary-en and -en-gb are built with SCOWL's --accents=strip: no word has a non-ASCII
      // letter, so "café" is wrong and its first suggestion is the plain spelling.
      { language: 'en-US', right: ['cafe', "don't"], wrong: ['café', 'naïve'], typo: 'café', expect: 'cafe' },
      { language: 'en-GB', right: ['cafe', 'colour'], wrong: ['café'], typo: 'café', expect: 'cafe' },
      { language: 'es', right: ['niño', 'señor', 'también', 'acción'], wrong: ['nino', 'senor'], typo: 'montañaa', expect: 'montaña' },
      { language: 'de', right: ['Straße', 'größer', 'Mädchen', 'Übung'], wrong: ['Strasze'], typo: 'Strase', expect: 'Straße' },
      { language: 'fr', right: ['été', 'œuvre', 'cœur', 'garçon', "l'homme"], wrong: ['ete', 'oeuvre'], typo: 'oeuvre', expect: 'œuvre' },
    ] as const;
    for (const c of cases) {
      const checker = await port.open(c.language);
      open.push(checker);
      const words = [...c.right, ...c.wrong];
      expect(await checker.check(words), c.language).toEqual(words.map((_, k) => k < c.right.length));
      expect(await checker.suggest(c.typo), c.language).toContain(c.expect);
      checker.close();
    }
  });

  it("French suggestions use the plain apostrophe the caller writes, never ’, once each", async () => {
    const fr = await createHunspellSpellCheck().open('fr');
    open.push(fr);
    for (const typo of ["l'hommee", "l'homem", "qu'ill", "l'éte", "d'accordd"]) {
      const list = await fr.suggest(typo);
      expect(list.some((w) => /[’ʼ]/.test(w)), `${typo}: ${list.join(' | ')}`).toBe(false);
      expect(new Set(list).size).toBe(list.length);
      expect(list.length).toBeLessThanOrEqual(8);
    }
    expect(await fr.suggest("l'hommee")).toContain("l'homme");
  });

  it('answers overlapping calls each in the order of its words', async () => {
    const en = await createHunspellSpellCheck().open('en-US');
    open.push(en);
    const lists = [
      ['the', 'teh', 'house', 'houze'],
      ['colourr', 'color'],
      Array.from({ length: 5000 }, (_, k) => (k % 3 === 0 ? 'wrongg' : 'right')),
    ];
    const [a, b, c, s] = await Promise.all([...lists.map((l) => en.check(l)), en.suggest('teh')]);
    expect(a).toEqual([true, false, true, false]);
    expect(b).toEqual([false, true]);
    expect(c).toEqual(lists[2]?.map((w) => w === 'right'));
    expect(s).toContain('the');
  });

  it('a call cancelled while the worker works rejects with the reason; later calls still work', async () => {
    const en = await createHunspellSpellCheck().open('en-US');
    open.push(en);
    const ac = new AbortController();
    const reason = new Error('scrolled away');
    const big = Array.from({ length: 200_000 }, (_, k) => `wordd${k}`);
    const pending = en.check(big, { signal: ac.signal });
    ac.abort(reason);
    expect(await rejection(pending)).toBe(reason);
    const s = new AbortController();
    const sp = en.suggest('houze', { signal: s.signal });
    s.abort(reason);
    expect(await rejection(sp)).toBe(reason);
    expect(await en.check(['house', 'houze'])).toEqual([true, false]);
    expect(await en.suggest('houze')).toContain('house');
  });

  it('close terminates the worker and rejects what was waiting', async () => {
    const made: Worker[] = [];
    const terminated: Worker[] = [];
    const port = createHunspellSpellCheck({
      createWorker: () => {
        const w = new Worker(new URL('../src/worker.ts', import.meta.url), { type: 'module' });
        const terminate = w.terminate.bind(w);
        w.terminate = () => {
          terminated.push(w);
          terminate();
        };
        made.push(w);
        return w;
      },
    });
    const fr = await port.open('fr');
    const waiting = fr.check(Array.from({ length: 50_000 }, () => 'maison'));
    fr.close();
    expect(await rejection(waiting)).toBeInstanceOf(Error);
    expect(terminated).toEqual(made);
    expect(await rejection(fr.check(['maison']))).toBeInstanceOf(Error);
  });

  it('a worker that dies fails its calls; the next open gets a new worker that works', async () => {
    const made: Worker[] = [];
    const port = createHunspellSpellCheck({
      createWorker: () => {
        const w = new Worker(new URL('../src/worker.ts', import.meta.url), { type: 'module' });
        made.push(w);
        return w;
      },
    });
    const es = await port.open('es');
    const waiting = es.check(Array.from({ length: 50_000 }, () => 'casa'));
    made[0]?.dispatchEvent(new ErrorEvent('error', { message: 'out of memory' }));
    expect(String(await rejection(waiting))).toMatch(/stopped/);
    expect(await rejection(es.check(['casa']))).toBeInstanceOf(Error);
    const again = await port.open('es');
    open.push(again);
    expect(made).toHaveLength(2);
    expect(await again.check(['casa', 'casaa'])).toEqual([true, false]);
  });

  it('a dictionary that is not on the server, or cannot be fetched, rejects with SpellUnavailableError', async () => {
    const missing = createHunspellSpellCheck({ assets: (l) => ({ ...assetsFor(l), dic: new URL('./no-such-dictionary.dic', assetsFor(l).dic).href }) });
    expect(await rejection(missing.open('de'))).toBeInstanceOf(SpellUnavailableError);
    const dead = createHunspellSpellCheck({ assets: (l) => ({ ...assetsFor(l), wasm: deadUrl() }) });
    expect(await rejection(dead.open('de'))).toBeInstanceOf(SpellUnavailableError);
    const throws = createHunspellSpellCheck({
      assets: () => {
        throw new Error('no such build');
      },
    });
    expect(await rejection(throws.open('de'))).toBeInstanceOf(SpellUnavailableError);
  });

  it('a browser without WebAssembly rejects with SpellUnavailableError and starts no worker', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    let workers = 0;
    const port = createHunspellSpellCheck({
      createWorker: () => {
        workers++;
        return new Worker(new URL('../src/worker.ts', import.meta.url), { type: 'module' });
      },
    });
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true, writable: true });
    try {
      expect(await rejection(port.open('en-US'))).toBeInstanceOf(SpellUnavailableError);
    } finally {
      if (saved) Object.defineProperty(globalThis, 'WebAssembly', saved);
    }
    expect(workers).toBe(0);
  });

  it('progress counts the bytes of the engine and the dictionary, with their total', async () => {
    const seen: { loaded: number; total: number | null }[] = [];
    const de = await createHunspellSpellCheck().open('de', { onProgress: (p) => seen.push(p) });
    open.push(de);
    const last = seen.at(-1);
    // The bytes of the three files as the server sends them (the engine, the .aff, the .dic).
    const files = assetsFor('de');
    const sizes = await Promise.all([files.wasm, files.aff, files.dic].map(async (url) => (await (await fetch(url)).arrayBuffer()).byteLength));
    expect(last?.loaded).toBe(sizes.reduce((a, b) => a + b, 0));
    expect(last?.total).toBe(last?.loaded);
    expect(seen.length).toBeGreaterThan(2);
  });

  it('an aborted open rejects with the reason and leaves nothing running', async () => {
    const made: Worker[] = [];
    const terminated: Worker[] = [];
    const port = createHunspellSpellCheck({
      createWorker: () => {
        const w = new Worker(new URL('../src/worker.ts', import.meta.url), { type: 'module' });
        const terminate = w.terminate.bind(w);
        w.terminate = () => {
          terminated.push(w);
          terminate();
        };
        made.push(w);
        return w;
      },
    });
    const ac = new AbortController();
    const reason = new Error('switched off');
    const p = port.open('fr', { signal: ac.signal, onProgress: () => ac.abort(reason) });
    expect(await rejection(p)).toBe(reason);
    expect(terminated).toEqual(made);
    expect(made).toHaveLength(1);
  });
});
