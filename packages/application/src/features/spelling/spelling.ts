import { MAX_SPELL_WORD_LENGTH } from '@core/domain';
import type { ProjectSpelling, SpellingPorts, SpellingState } from './api';
import type { ProjectRole } from '../../shared/roles';
import { personalWordProblem, PersonalWordError, type PersonalWordsPort } from './personal-words-port';
import type { ProjectDocument } from '../../shared/ports/project-document';
import { isSpellLanguage, type SpellCheckPort, type SpellChecker, type SpellLanguage } from './spell-check-port';
import { ReadOnlyProjectError } from '../../shared/errors';

export const SPELL_CACHE_SIZE = 50_000;
const MAX_SUGGESTIONS = 8;

export const BUILT_IN_WORDS: readonly string[] = Object.freeze([
  'LaTeX', 'LaTeXe', 'TeX', 'BibTeX', 'BibLaTeX', 'biblatex', 'XeLaTeX', 'LuaLaTeX', 'pdfLaTeX', 'pdflatex', 'xelatex', 'lualatex', 'XeTeX', 'LuaTeX', 'pdfTeX',
  'ConTeXt', 'MiKTeX', 'MacTeX', 'TeXLive', 'TeXstudio', 'TeXShop', 'Overleaf', 'Openleaf', 'latexmk', 'biber', 'Biber', 'natbib', 'amsmath', 'hyperref',
  'TikZ', 'PGF', 'pgfplots', 'KOMA', 'Beamer', 'beamer', 'arXiv', 'Zotero', 'Mendeley', 'SyncTeX', 'synctex', 'Hunspell', 'UTF',
]);

export interface SpellingHost {
  readonly document: ProjectDocument;
  readonly spellCheck: SpellCheckPort;
  readonly personalWords: PersonalWordsPort;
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

function inList(set: ReadonlySet<string>, word: string): boolean {
  if (set.has(word)) return true;
  const lower = lowerFirst(word);
  if (lower !== word && upperFirst(lower) === word && set.has(lower)) return true;
  if (word.length > 2 && word.endsWith("'s")) return inList(set, word.slice(0, -2));
  return false;
}

const NONE: readonly string[] = Object.freeze([]);
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function spellingPorts(ports: SpellingPorts): { spellCheck: SpellCheckPort; personalWords: PersonalWordsPort; defaultLanguage: SpellLanguage } {
  return { spellCheck: ports.spellCheck, personalWords: ports.personalWords, defaultLanguage: ports.spellLanguage };
}

export class SessionSpelling implements ProjectSpelling {
  private enabled = false;
  private closed = false;
  private status: SpellingState['status'] = 'off';
  private progress: SpellingState['progress'] = null;
  private language: SpellLanguage;
  private snapshot: SpellingState | null = null;
  private checker: SpellChecker | null = null;
  private loadSeq = 0;
  private loading: AbortController | null = null;
  private readonly cache = new Map<SpellLanguage, Map<string, boolean>>();
  private cached = 0;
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
      if (seq === this.cacheSeq && load === this.loadSeq && !this.closed) for (const [w, ok] of fresh) this.remember(language, w, ok);
    }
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

  private stop(): void {
    this.loadSeq++;
    this.loading?.abort(new DOMException('spell check stopped', 'AbortError'));
    this.loading = null;
    const checker = this.checker;
    this.checker = null;
    try {
      checker?.close();
    } catch {}
  }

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
      this.start(true);
    } else this.set(this.status, this.progress, true);
  }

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
      () => {},
    );
  }

  private setPersonal(list: readonly string[]): void {
    const next = [...new Set(list)].sort(byCodeUnit);
    if (next.length === this.learnedList.length && next.every((w, k) => w === this.learnedList[k])) return;
    this.personal = new Set(next);
    this.learnedList = Object.freeze(next);
    this.emptyCache();
    this.notify();
  }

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
