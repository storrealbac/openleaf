/*
 * The spell check of a project (M4f): ProjectSession.spelling, on the
 * document's settings, this device's spell check engine (SpellCheckPort) and
 * this person's own words (PersonalWordsPort). The editor finds the words
 * (spellWords in @core/domain) and asks check() about them; this decides.
 *
 * The checker. Nothing is opened while the switch is off (setEnabled(false),
 * the start). Switching on opens the checker of the project's language, once:
 * check() never opens one. Switching off, a language change and close() close
 * it, also while it is still loading: the load is aborted, and a checker that
 * arrives after all is closed, never kept. A failed load gives 'unavailable';
 * switching off and on tries again.
 *
 * The language is the project's (ProjectSettings.spellLanguage, shared with
 * every copy), else the app's (`defaultLanguage`). A value that is no
 * SpellLanguage (another device wrote it) reads as unset. A collaborator's
 * change arrives through the document's change notice, like an edit here.
 * setLanguage is for editors: a viewer gets ReadOnlyProjectError and nothing
 * is written.
 *
 * A word is right when the built-in list, the personal words or the engine
 * says so. A built-in or personal word matches as written, and with its first
 * letter in capitals (`kubernetes` learned: `Kubernetes` passes, not the other
 * way round), and with a possessive 's after it (`LaTeX's`). Words are read in
 * Unicode NFC (a dictionary's form), and a word longer than
 * MAX_SPELL_WORD_LENGTH is answered right without being sent. While the
 * checker is not ready, every word is right: the editor draws nothing.
 *
 * The cache holds the engine's answers per language and word (at most
 * SPELL_CACHE_SIZE, emptied when full). It is emptied when a word is learned
 * or unlearned, here or in another tab; an answer that arrives for a check
 * asked before that is returned to its caller but not cached.
 *
 * onChange fires once for each real change of state(), of the language, or of
 * the personal words. close() closes the checker, drops every listener (its
 * own on the document and the personal words included) and holds no timer;
 * afterwards check() answers right and suggest() nothing.
 */
import { MAX_SPELL_WORD_LENGTH } from '@core/domain';
import type { ProjectSpelling, SpellingPorts, SpellingState } from './api';
import type { ProjectRole } from '../../shared/roles';
import { MAX_PERSONAL_WORDS, personalWordProblem, PersonalWordError, type PersonalWordsPort } from './personal-words-port';
import type { ProjectDocument } from '../../shared/ports/project-document';
import { SpellUnavailableError, isSpellLanguage, type SpellCheckPort, type SpellChecker, type SpellLanguage } from './spell-check-port';
import { ReadOnlyProjectError } from '../../shared/errors';

/** Engine answers kept, over every language; the cache is emptied when it is full. */
export const SPELL_CACHE_SIZE = 50_000;
/** Suggestions given: at most this many, each at most MAX_SPELL_WORD_LENGTH long. */
const MAX_SUGGESTIONS = 8;

/** Words every LaTeX writer uses that no dictionary has. */
export const BUILT_IN_WORDS: readonly string[] = Object.freeze([
  'LaTeX', 'LaTeXe', 'TeX', 'BibTeX', 'BibLaTeX', 'biblatex', 'XeLaTeX', 'LuaLaTeX', 'pdfLaTeX', 'pdflatex', 'xelatex', 'lualatex', 'XeTeX', 'LuaTeX', 'pdfTeX',
  'ConTeXt', 'MiKTeX', 'MacTeX', 'TeXLive', 'TeXstudio', 'TeXShop', 'Overleaf', 'Openleaf', 'latexmk', 'biber', 'Biber', 'natbib', 'amsmath', 'hyperref',
  'TikZ', 'PGF', 'pgfplots', 'KOMA', 'Beamer', 'beamer', 'arXiv', 'Zotero', 'Mendeley', 'SyncTeX', 'synctex', 'Hunspell', 'UTF',
]);

export interface SpellingHost {
  readonly document: ProjectDocument;
  readonly spellCheck: SpellCheckPort;
  readonly personalWords: PersonalWordsPort;
  /** The language while the project has none: the one the app was opened in. */
  readonly defaultLanguage: SpellLanguage;
  role(): ProjectRole;
  assertOpen(): void;
}

const upperFirst = (w: string): string => {
  const first = String.fromCodePoint(w.codePointAt(0) ?? 0);
  return first.toUpperCase() + w.slice(first.length);
};
const lowerFirst = (w: string): string => {
  const first = String.fromCodePoint(w.codePointAt(0) ?? 0);
  return first.toLowerCase() + w.slice(first.length);
};

/** Whether `word` is in `set` as written, with its first letter in capitals, or with a possessive 's. */
function inList(set: ReadonlySet<string>, word: string): boolean {
  if (set.has(word)) return true;
  const lower = lowerFirst(word);
  if (lower !== word && upperFirst(lower) === word && set.has(lower)) return true;
  if (word.length > 2 && word.endsWith("'s")) return inList(set, word.slice(0, -2));
  return false;
}

const NONE: readonly string[] = Object.freeze([]);
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Without a SpellCheckPort (a composition that has none yet): every open fails, so switching on gives 'unavailable'. */
const NO_ENGINE: SpellCheckPort = { open: () => Promise.reject(new SpellUnavailableError('no spell check engine is configured')) };

/** Without a PersonalWordsPort: the words last as long as the app (one list per Ports object). */
class AppPersonalWords implements PersonalWordsPort {
  private readonly list = new Set<string>();
  private readonly listeners = new Set<() => void>();
  words(): Promise<readonly string[]> {
    return Promise.resolve(Object.freeze([...this.list].sort(byCodeUnit)));
  }
  add(word: string): Promise<void> {
    const problem = personalWordProblem(word);
    if (problem) return Promise.reject(new PersonalWordError(problem));
    if (this.list.has(word)) return Promise.resolve();
    if (this.list.size >= MAX_PERSONAL_WORDS) return Promise.reject(new PersonalWordError(`at most ${MAX_PERSONAL_WORDS} personal words`));
    this.list.add(word);
    this.changed();
    return Promise.resolve();
  }
  remove(word: string): Promise<void> {
    if (this.list.delete(word)) this.changed();
    return Promise.resolve();
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private changed(): void {
    for (const l of [...this.listeners]) queueMicrotask(l);
  }
}
const appWords = new WeakMap<object, PersonalWordsPort>();

/** The spell check's ports of a composition, with the stand-ins above for those it does not pass. */
export function spellingPorts(ports: SpellingPorts): { spellCheck: SpellCheckPort; personalWords: PersonalWordsPort; defaultLanguage: SpellLanguage } {
  let personalWords = ports.personalWords;
  if (!personalWords) {
    personalWords = appWords.get(ports) ?? new AppPersonalWords();
    appWords.set(ports, personalWords);
  }
  return { spellCheck: ports.spellCheck ?? NO_ENGINE, personalWords, defaultLanguage: isSpellLanguage(ports.spellLanguage) ? ports.spellLanguage : 'en-US' };
}

export class SessionSpelling implements ProjectSpelling {
  private enabled = false;
  private closed = false;
  private status: SpellingState['status'] = 'off';
  private progress: SpellingState['progress'] = null;
  private language: SpellLanguage;
  private snapshot: SpellingState | null = null;
  private checker: SpellChecker | null = null;
  /** Bumped by every open and close: a load that finds another number was overtaken. */
  private loadSeq = 0;
  private loading: AbortController | null = null;
  /** Engine answers by language, then word. */
  private readonly cache = new Map<SpellLanguage, Map<string, boolean>>();
  private cached = 0;
  /** Bumped whenever the cache is emptied: an answer asked before is not stored. */
  private cacheSeq = 0;
  private personal: ReadonlySet<string> = new Set();
  private learnedList: readonly string[] = NONE;
  private readSeq = 0;
  private readonly builtIn = new Set(BUILT_IN_WORDS);
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: (() => void)[] = [];

  constructor(private readonly host: SpellingHost) {
    this.language = this.projectLanguage();
    this.unsubscribe.push(
      host.document.onChange((e) => {
        if (e.settings) this.settingsChanged();
      }),
      host.personalWords.onChange(() => this.readPersonal()),
    );
    this.readPersonal();
  }

  state(): SpellingState {
    this.snapshot ??= Object.freeze({ status: this.status, language: this.language, progress: this.progress ? Object.freeze({ ...this.progress }) : null });
    return this.snapshot;
  }

  onChange(listener: () => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setEnabled(on: boolean): void {
    if (this.closed || on === this.enabled) return;
    this.enabled = on;
    if (on) this.start();
    else {
      this.stop();
      this.set('off', null);
    }
  }

  setLanguage(language: SpellLanguage): void {
    this.host.assertOpen();
    if (this.host.role() === 'viewer') throw new ReadOnlyProjectError('a viewer cannot change the spell check language');
    if (!isSpellLanguage(language)) throw new TypeError(`not a spell check language: ${String(language)}`);
    if (this.host.document.getSettings().spellLanguage === language) return;
    // The document's change notice (settingsChanged) does the rest, here as for a collaborator's change.
    this.host.document.setSettings({ spellLanguage: language });
  }

  async check(words: readonly string[]): Promise<readonly boolean[]> {
    const checker = this.checker;
    if (this.closed || this.status !== 'ready' || !checker) return words.map(() => true);
    const language = checker.language;
    const forms = words.map((w) => (typeof w === 'string' && w.length <= MAX_SPELL_WORD_LENGTH ? w.normalize('NFC') : null));
    const byWord = this.cacheOf(language);
    const ask: string[] = [];
    const asked = new Set<string>();
    for (const w of forms) {
      if (w === null || w.length > MAX_SPELL_WORD_LENGTH || this.known(w) || byWord.has(w) || asked.has(w)) continue;
      asked.add(w);
      ask.push(w);
    }
    const seq = this.cacheSeq;
    const load = this.loadSeq;
    const fresh = new Map<string, boolean>();
    if (ask.length > 0) {
      let answers: readonly boolean[];
      try {
        answers = await checker.check(ask);
      } catch {
        return words.map(() => true);
      }
      for (let k = 0; k < ask.length; k++) fresh.set(ask[k] ?? '', answers[k] === true);
      // Not for a checker closed or reopened meanwhile (a port may hand back the same object).
      if (seq === this.cacheSeq && load === this.loadSeq && !this.closed) for (const [w, ok] of fresh) this.remember(language, w, ok);
    }
    // Read the personal words now, not before the wait: a word learned meanwhile is right.
    return forms.map((w) => w === null || w.length > MAX_SPELL_WORD_LENGTH || this.known(w) || (fresh.get(w) ?? byWord.get(w) ?? true));
  }

  async suggest(word: string): Promise<readonly string[]> {
    const checker = this.checker;
    if (this.closed || this.status !== 'ready' || !checker || typeof word !== 'string' || word.length === 0 || word.length > MAX_SPELL_WORD_LENGTH) return NONE;
    let list: readonly unknown[];
    try {
      list = await checker.suggest(word.normalize('NFC'));
    } catch {
      return NONE;
    }
    if (!Array.isArray(list)) return NONE;
    const out: string[] = [];
    for (const s of list) {
      if (typeof s !== 'string' || s.length === 0 || s.length > MAX_SPELL_WORD_LENGTH || out.includes(s)) continue;
      out.push(s);
      if (out.length === MAX_SUGGESTIONS) break;
    }
    return Object.freeze(out);
  }

  async learn(word: string): Promise<void> {
    const w = typeof word === 'string' ? word.normalize('NFC') : word;
    const problem = personalWordProblem(w);
    if (problem) throw new PersonalWordError(problem);
    await this.host.personalWords.add(w);
    if (this.closed || this.personal.has(w)) return;
    this.setPersonal([...this.personal, w]);
  }

  async unlearn(word: string): Promise<void> {
    if (typeof word !== 'string') return;
    const w = word.normalize('NFC');
    await this.host.personalWords.remove(w);
    if (this.closed || !this.personal.has(w)) return;
    this.setPersonal([...this.personal].filter((x) => x !== w));
  }

  learned(): readonly string[] {
    return this.learnedList;
  }

  close(): void {
    if (this.closed) return;
    this.stop();
    this.closed = true;
    for (const off of this.unsubscribe) off();
    this.unsubscribe.length = 0;
    this.listeners.clear();
    this.cache.clear();
    this.cached = 0;
    this.cacheSeq++;
    this.readSeq++;
    this.personal = new Set();
    this.learnedList = NONE;
    this.status = 'off';
    this.progress = null;
    this.snapshot = null;
  }

  // --- the checker ---

  private start(force = false): void {
    const seq = ++this.loadSeq;
    const controller = new AbortController();
    this.loading = controller;
    const language = this.language;
    this.set('loading', null, force);
    this.host.spellCheck
      .open(language, {
        signal: controller.signal,
        onProgress: (p) => {
          if (seq !== this.loadSeq || this.closed) return;
          const loaded = Number.isFinite(p?.loaded) ? Math.max(0, p.loaded) : 0;
          const total = typeof p?.total === 'number' && Number.isFinite(p.total) ? p.total : null;
          if (this.progress && this.progress.loaded === loaded && this.progress.total === total) return;
          this.set('loading', { loaded, total });
        },
      })
      .then(
        (checker) => {
          if (seq !== this.loadSeq || this.closed) {
            checker.close();
            return;
          }
          this.loading = null;
          this.checker = checker;
          this.set('ready', null);
        },
        () => {
          if (seq !== this.loadSeq || this.closed) return;
          this.loading = null;
          this.set('unavailable', null);
        },
      );
  }

  /** Closes the checker, or abandons its load. */
  private stop(): void {
    this.loadSeq++;
    this.loading?.abort(new DOMException('spell check stopped', 'AbortError'));
    this.loading = null;
    const checker = this.checker;
    this.checker = null;
    try {
      checker?.close();
    } catch {
      // A checker that cannot close is dropped all the same.
    }
  }

  // --- the language ---

  private projectLanguage(): SpellLanguage {
    const stored = this.host.document.getSettings().spellLanguage;
    return isSpellLanguage(stored) ? stored : this.host.defaultLanguage;
  }

  private settingsChanged(): void {
    if (this.closed) return;
    const language = this.projectLanguage();
    if (language === this.language) return;
    this.language = language;
    if (this.enabled) {
      this.stop();
      this.start(true); // notifies once, with the new language, as 'loading'
    } else this.set(this.status, this.progress, true);
  }

  // --- words ---

  private known(w: string): boolean {
    return inList(this.builtIn, w) || inList(this.personal, w);
  }

  private cacheOf(language: SpellLanguage): Map<string, boolean> {
    let m = this.cache.get(language);
    if (!m) {
      m = new Map();
      this.cache.set(language, m);
    }
    return m;
  }

  private remember(language: SpellLanguage, word: string, ok: boolean): void {
    if (this.cached >= SPELL_CACHE_SIZE) this.emptyCache();
    const m = this.cacheOf(language);
    if (!m.has(word)) this.cached++;
    m.set(word, ok);
  }

  private emptyCache(): void {
    this.cache.clear();
    this.cached = 0;
    this.cacheSeq++;
  }

  private readPersonal(): void {
    if (this.closed) return;
    const seq = ++this.readSeq;
    this.host.personalWords.words().then(
      (list) => {
        if (seq !== this.readSeq || this.closed || !Array.isArray(list)) return;
        this.setPersonal(list.filter((w): w is string => typeof w === 'string' && personalWordProblem(w) === null));
      },
      () => {
        // Unreadable: the words known so far stay.
      },
    );
  }

  /** The personal words become `list`; notifies (and empties the cache) when that is a change. */
  private setPersonal(list: readonly string[]): void {
    const next = [...new Set(list)].sort(byCodeUnit);
    if (next.length === this.learnedList.length && next.every((w, k) => w === this.learnedList[k])) return;
    this.personal = new Set(next);
    this.learnedList = Object.freeze(next);
    this.emptyCache();
    this.notify();
  }

  // --- state ---

  private set(status: SpellingState['status'], progress: SpellingState['progress'], force = false): void {
    if (!force && status === this.status && progress === this.progress) return;
    this.status = status;
    this.progress = progress;
    this.snapshot = null;
    this.notify();
  }

  private notify(): void {
    if (this.closed) return;
    for (const l of [...this.listeners]) l();
  }
}
