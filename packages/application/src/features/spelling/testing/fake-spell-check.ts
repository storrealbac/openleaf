import { SpellUnavailableError, type SpellCheckPort, type SpellChecker, type SpellLanguage } from '../spell-check-port';

/*
 * SpellCheckPort in memory (M4f): a word list per language stands for a
 * Hunspell dictionary. It passes spellCheckContract like the real adapter
 * (libs/spell-hunspell), with the contract's samples (SPELL_SAMPLES) in its
 * lists.
 *
 * As Hunspell does: a word in the list is right as written, and a list word in
 * lower case is also right with a capital first letter and in capitals; a word
 * in capitals in the list is right only so. Suggestions: list words at one or
 * two edits (insert, delete, replace, swap), nearest first, at most 8.
 *
 * Tests set: `delayMs` (an open takes that long, in setTimeout; 0: a
 * microtask), `failNext(n)` (the next n opens reject with
 * SpellUnavailableError), `unavailable` (every open rejects). They read:
 * `opens` (every open asked, by language), `openCheckers()` (loaded and not
 * closed), `checked` (every word sent to check, in order), `suggested`.
 */

/** A small word list per language; the contract's samples are added to it. */
const BASE_WORDS: Readonly<Record<SpellLanguage, readonly string[]>> = {
  'en-US': ['the', 'a', 'and', 'of', 'to', 'in', 'is', 'it', 'that', 'this', 'with', 'for', 'as', 'by', 'on', 'we', 'text', 'word', 'words', 'house', 'color', 'organize', 'spell', 'check', 'running', 'NASA'],
  'en-GB': ['the', 'a', 'and', 'of', 'to', 'in', 'is', 'it', 'that', 'this', 'with', 'for', 'as', 'by', 'on', 'we', 'text', 'word', 'words', 'house', 'colour', 'organise', 'spell', 'check', 'running', 'NASA'],
  es: ['el', 'la', 'de', 'que', 'y', 'en', 'un', 'una', 'casa', 'niño', 'señor', 'montaña', 'año', 'texto', 'palabra'],
  de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'Haus', 'Straße', 'Größe', 'Lebenslauf', 'Muttersprache', 'Berufserfahrung', 'Vorschau', 'finden', 'gehen', 'Wort'],
  fr: ['le', 'la', 'les', 'de', 'et', 'un', 'une', 'maison', 'été', 'être', 'cœur', 'homme', "l'homme", "qu'il", 'mot', 'texte'],
};

export interface FakeSpellCheckOptions {
  /** Words per language, added to the base lists. */
  words?: Partial<Record<SpellLanguage, readonly string[]>>;
  delayMs?: number;
}

const lowerFirst = (w: string): string => {
  const first = String.fromCodePoint(w.codePointAt(0) ?? 0);
  return first.toLowerCase() + w.slice(first.length);
};
const isCapitalized = (w: string): boolean => {
  const first = String.fromCodePoint(w.codePointAt(0) ?? 0);
  return first !== first.toLowerCase() && w.slice(first.length) === w.slice(first.length).toLowerCase();
};
const isAllCaps = (w: string): boolean => w === w.toUpperCase() && w !== w.toLowerCase();

/** Damerau–Levenshtein distance, cut off above `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((d[i - 1]?.[j] ?? 0) + 1, (d[i]?.[j - 1] ?? 0) + 1, (d[i - 1]?.[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (d[i - 2]?.[j - 2] ?? 0) + 1);
      (d[i] as number[])[j] = v;
    }
  }
  return d[a.length]?.[b.length] ?? max + 1;
}

function rejection(signal: AbortSignal | undefined): unknown {
  return signal?.reason ?? new DOMException('aborted', 'AbortError');
}

class FakeChecker implements SpellChecker {
  closed = false;
  constructor(
    readonly language: SpellLanguage,
    private readonly list: ReadonlySet<string>,
    private readonly owner: FakeSpellCheck,
  ) {}

  private known(w: string): boolean {
    if (this.list.has(w)) return true;
    const lower = w.toLowerCase();
    if (isAllCaps(w) && (this.list.has(lower) || this.list.has(lower.charAt(0).toUpperCase() + lower.slice(1)))) return true;
    return isCapitalized(w) && this.list.has(lowerFirst(w));
  }

  check(words: readonly string[], opts?: { signal?: AbortSignal }): Promise<readonly boolean[]> {
    if (this.closed) return Promise.reject(new Error('the spell checker is closed'));
    if (opts?.signal?.aborted) return Promise.reject(rejection(opts.signal));
    this.owner.checked.push(...words);
    return Promise.resolve(words.map((w) => typeof w === 'string' && this.known(w)));
  }

  suggest(word: string, opts?: { signal?: AbortSignal }): Promise<readonly string[]> {
    if (this.closed) return Promise.reject(new Error('the spell checker is closed'));
    if (opts?.signal?.aborted) return Promise.reject(rejection(opts.signal));
    this.owner.suggested.push(word);
    if (typeof word !== 'string' || word.length > 100) return Promise.resolve([]);
    const scored: [string, number][] = [];
    for (const w of this.list) {
      const d = distance(word.toLowerCase(), w.toLowerCase(), 2);
      if (d <= 2 && w !== word) scored.push([isCapitalized(word) && !isCapitalized(w) ? w.charAt(0).toUpperCase() + w.slice(1) : w, d]);
    }
    scored.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return Promise.resolve(scored.slice(0, 8).map(([w]) => w));
  }

  close(): void {
    this.closed = true;
  }
}

/**
 * A page with no spell check engine (the self-test page, tests that do not check spelling): every open rejects at
 * once with SpellUnavailableError, with no progress, so switching the spell check on gives 'unavailable'. `opens`
 * counts the opens asked.
 */
export class UnavailableSpellCheck implements SpellCheckPort {
  opens = 0;
  open(): Promise<SpellChecker> {
    this.opens++;
    return Promise.reject(new SpellUnavailableError('no spell check engine is configured'));
  }
}

export class FakeSpellCheck implements SpellCheckPort {
  delayMs: number;
  unavailable = false;
  /** Every open asked for, in order. */
  readonly opens: SpellLanguage[] = [];
  readonly checked: string[] = [];
  readonly suggested: string[] = [];
  private failures = 0;
  private readonly lists: Record<SpellLanguage, Set<string>>;
  private readonly checkers: FakeChecker[] = [];

  constructor(options: FakeSpellCheckOptions = {}) {
    this.delayMs = options.delayMs ?? 0;
    const lists = {} as Record<SpellLanguage, Set<string>>;
    for (const [lang, base] of Object.entries(BASE_WORDS) as [SpellLanguage, readonly string[]][]) lists[lang] = new Set([...base, ...(options.words?.[lang] ?? [])]);
    this.lists = lists;
  }

  /** The next `n` opens reject with SpellUnavailableError. */
  failNext(n = 1): void {
    this.failures += n;
  }

  /** Adds words to a language's list (checkers already open see them). */
  addWords(language: SpellLanguage, words: readonly string[]): void {
    for (const w of words) this.lists[language].add(w);
  }

  /** Checkers loaded and not closed. */
  openCheckers(): readonly SpellChecker[] {
    return this.checkers.filter((c) => !c.closed);
  }

  async open(language: SpellLanguage, opts: { signal?: AbortSignal; onProgress?(p: { loaded: number; total: number | null }): void } = {}): Promise<SpellChecker> {
    const { signal, onProgress } = opts;
    if (signal?.aborted) throw rejection(signal);
    this.opens.push(language);
    const total = 1000;
    onProgress?.({ loaded: 0, total });
    if (this.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, this.delayMs);
        const onAbort = (): void => {
          clearTimeout(t);
          reject(rejection(signal));
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    } else await Promise.resolve();
    if (signal?.aborted) throw rejection(signal);
    if (this.unavailable || this.failures > 0) {
      if (this.failures > 0) this.failures--;
      throw new SpellUnavailableError(`the ${language} dictionary could not be loaded`);
    }
    onProgress?.({ loaded: total, total });
    const checker = new FakeChecker(language, this.lists[language], this);
    this.checkers.push(checker);
    return checker;
  }
}
