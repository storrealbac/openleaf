import { describe, expect, it } from 'vitest';
import { SPELL_LANGUAGES, SpellUnavailableError, type SpellCheckPort, type SpellLanguage } from '../../ports/spell-check';
import { registrar, type ContractOptions } from '../../shared/testing/contracts/helpers';

/** Words a language's dictionary must take and refuse, and one misspelling with the word it must suggest. */
export interface SpellSample { right: readonly string[]; wrong: readonly string[]; suggest: { word: string; expect: string } }

/**
 * The default samples, for the real dictionaries of the plan (SCOWL en_US and
 * en_GB-ise, rla-es, igerman98, Grammalecte) and for FakeSpellCheck, whose
 * lists hold them. German is Review Focus 1. An adapter whose dictionary
 * differs passes its own in the harness.
 */
export const SPELL_SAMPLES: Readonly<Record<SpellLanguage, SpellSample>> = {
  'en-US': { right: ['the', 'house', 'color', 'organize', 'The', 'HOUSE'], wrong: ['teh', 'houze', 'colourr'], suggest: { word: 'teh', expect: 'the' } },
  'en-GB': { right: ['the', 'house', 'colour', 'organise'], wrong: ['teh', 'houze'], suggest: { word: 'colourr', expect: 'colour' } },
  es: { right: ['casa', 'niño', 'señor', 'montaña'], wrong: ['casaa', 'montanya'], suggest: { word: 'casaa', expect: 'casa' } },
  de: { right: ['Lebenslauf', 'Muttersprache', 'Berufserfahrung', 'Vorschau', 'finden', 'gehen'], wrong: ['Lebenslaauf'], suggest: { word: 'Lebenslaauf', expect: 'Lebenslauf' } },
  fr: { right: ['maison', 'été', 'être'], wrong: ['maisonn'], suggest: { word: 'maisonn', expect: 'maison' } },
};

/** What spellCheckContract needs to drive one adapter. */
export interface SpellCheckHarness {
  port: SpellCheckPort;
  /** The next open rejects with SpellUnavailableError (a download that fails; no WebAssembly). */
  failNextOpen(): void;
  /** From now on an open takes at least this long (real time), so a cancel can land during one. */
  slow(ms: number): void;
  /** Default SPELL_SAMPLES. */
  samples?: Readonly<Record<SpellLanguage, SpellSample>>;
}

const C = {
  check: 'every language: check answers true for right words and false for wrong ones, in the order given, one per word',
  empty: 'check of no words answers an empty list',
  suggest: 'suggest gives the expected word for a misspelling: plain strings, at most 8',
  close: 'after close, check and suggest reject; another checker goes on',
  untrusted: 'any string is answered without throwing: empty, 100,000 letters, control and direction characters, half a surrogate pair, an emoji',
  unavailable: 'a failed load rejects with SpellUnavailableError, and the next open works',
  cancel: 'an aborted signal rejects open with its reason; a signal aborted during a load does too',
  checkCancel: 'check and suggest with an aborted signal reject with its reason',
  progress: 'progress never goes back, and its total is null or at least what was loaded',
} as const;

/** The case names of spellCheckContract, for `expectedFailures`. */
export const SPELL_CHECK_CASES: readonly string[] = Object.values(C);

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** Registers the SpellCheckPort contract. `factory` gives a fresh harness for each test. Real timers throughout. */
export function spellCheckContract(factory: () => SpellCheckHarness | Promise<SpellCheckHarness>, options?: ContractOptions & { timeoutMs?: number }): void {
  describe('SpellCheckPort contract', () => {
    const test = registrar(it, options, SPELL_CHECK_CASES);
    const samplesOf = (h: SpellCheckHarness) => h.samples ?? SPELL_SAMPLES;

    test(C.check, async () => {
      const h = await factory();
      for (const language of SPELL_LANGUAGES) {
        const s = samplesOf(h)[language];
        const checker = await h.port.open(language);
        expect(checker.language).toBe(language);
        const words = [...s.right, ...s.wrong];
        const order = words.map((_, k) => k).sort((a, b) => ((a * 7) % 5) - ((b * 7) % 5));
        const mixed = order.map((k) => words[k] ?? '');
        const answers = await checker.check(mixed);
        expect(answers, language).toEqual(order.map((k) => k < s.right.length));
        checker.close();
      }
    });

    test(C.empty, async () => {
      const h = await factory();
      const checker = await h.port.open('en-US');
      expect(await checker.check([])).toEqual([]);
      checker.close();
    });

    test(C.suggest, async () => {
      const h = await factory();
      for (const language of SPELL_LANGUAGES) {
        const s = samplesOf(h)[language];
        const checker = await h.port.open(language);
        const list = await checker.suggest(s.suggest.word);
        expect(list, language).toContain(s.suggest.expect);
        expect(list.length).toBeLessThanOrEqual(8);
        expect(list.every((w) => typeof w === 'string' && w !== '')).toBe(true);
        checker.close();
      }
    });

    test(C.close, async () => {
      const h = await factory();
      const a = await h.port.open('en-US');
      const b = await h.port.open('de');
      a.close();
      expect(await rejection(a.check(['the']))).toBeInstanceOf(Error);
      expect(await rejection(a.suggest('teh'))).toBeInstanceOf(Error);
      expect(() => a.close()).not.toThrow();
      const de = samplesOf(h).de;
      expect(await b.check([...de.right.slice(0, 1)])).toEqual([true]);
      b.close();
    });

    test(C.untrusted, async () => {
      const h = await factory();
      const checker = await h.port.open('en-US');
      const odd = ['', 'x'.repeat(100_000), 'a\u0000b', '‮evil', '\ud800', 'word\ud800', '😀', '   '];
      const answers = await checker.check(odd);
      expect(answers).toHaveLength(odd.length);
      expect(answers.every((a) => typeof a === 'boolean')).toBe(true);
      for (const w of [...odd.filter((w) => w.length < 1000), 'y'.repeat(1000)]) {
        const list = await checker.suggest(w);
        expect(Array.isArray(list)).toBe(true);
        expect(list.length).toBeLessThanOrEqual(8);
        expect(list.every((s) => typeof s === 'string')).toBe(true);
      }
      checker.close();
    });

    test(C.unavailable, async () => {
      const h = await factory();
      h.failNextOpen();
      expect(await rejection(h.port.open('fr'))).toBeInstanceOf(SpellUnavailableError);
      const checker = await h.port.open('fr');
      expect(await checker.check([samplesOf(h).fr.right[0] ?? ''])).toEqual([true]);
      checker.close();
    });

    test(C.cancel, async () => {
      const h = await factory();
      const already = new AbortController();
      const reason = new Error('already');
      already.abort(reason);
      expect(await rejection(h.port.open('es', { signal: already.signal }))).toBe(reason);
      h.slow(200);
      const during = new AbortController();
      const later = new Error('cancelled');
      const p = rejection(h.port.open('es', { signal: during.signal }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      during.abort(later);
      expect(await p).toBe(later);
    });

    test(C.checkCancel, async () => {
      const h = await factory();
      const checker = await h.port.open('en-US');
      const ac = new AbortController();
      const reason = new Error('stop');
      ac.abort(reason);
      expect(await rejection(checker.check(['the'], { signal: ac.signal }))).toBe(reason);
      expect(await rejection(checker.suggest('teh', { signal: ac.signal }))).toBe(reason);
      checker.close();
    });

    test(C.progress, async () => {
      const h = await factory();
      const seen: { loaded: number; total: number | null }[] = [];
      const checker = await h.port.open('de', { onProgress: (p) => seen.push({ ...p }) });
      for (let k = 1; k < seen.length; k++) expect(seen[k]?.loaded ?? 0).toBeGreaterThanOrEqual(seen[k - 1]?.loaded ?? 0);
      for (const p of seen) {
        expect(p.loaded).toBeGreaterThanOrEqual(0);
        if (p.total !== null) expect(p.total).toBeGreaterThanOrEqual(p.loaded);
      }
      checker.close();
    });
  });
}
