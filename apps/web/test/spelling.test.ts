// Spell check in the app (app/features/spelling, app/composition/spelling.ts): the language a
// project without one is checked in, the editors' SpellingSource and its key, the lazy engine
// port, the device switch's stored value, and what the Licenses page shows. The screens are
// tested as stories and end to end (tests/e2e/110 to 115).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MAX_PERSONAL_WORDS,
  PersonalWordError,
  SpellUnavailableError,
  type ProjectSpelling,
  type SpellCheckPort,
  type SpellLanguage,
  type SpellingState,
  type SpellingStatus,
} from '@core/application';
import { describe, expect, it } from 'vitest';
import { lazySpellCheck } from '../app/composition/spelling';
import { DEFAULT_EDITOR_SETTINGS, parseEditorSettings } from '../app/features/editor-aids/settings';
import { isLatexPath, spellLanguageFor } from '../app/features/spelling/language';
import { emacsEntry, licenseEntries, missingNotices } from '../app/features/spelling/licenses';
import { percentOf } from '../app/features/spelling/SpellingSettings';
import { ProjectSpellingSource, refusalOf } from '../app/features/spelling/source';
import { MISSING_NOTICES, SPELL_LICENSES } from '../../../libs/spell-hunspell/src/licenses';

const root = join(import.meta.dirname, '..', '..', '..');

/** A ProjectSpelling whose state and words a test sets; counts the calls the source makes. */
class FakeSpelling implements ProjectSpelling {
  status: SpellingStatus = 'off';
  language: SpellLanguage = 'en-US';
  progress: SpellingState['progress'] = null;
  words: readonly string[] = Object.freeze([]);
  learnFails: unknown = null;
  calls = { check: 0, suggest: 0, learn: 0 };
  private snapshot: SpellingState | null = null;
  private readonly listeners = new Set<() => void>();

  set(patch: Partial<Pick<FakeSpelling, 'status' | 'language' | 'progress'>>): void {
    Object.assign(this, patch);
    this.snapshot = null;
    this.changed();
  }
  setWords(words: readonly string[]): void {
    this.words = Object.freeze([...words]);
    this.changed();
  }
  changed(): void {
    for (const l of [...this.listeners]) l();
  }
  state(): SpellingState {
    this.snapshot ??= { status: this.status, language: this.language, progress: this.progress };
    return this.snapshot;
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  setEnabled(): void {}
  setLanguage(language: SpellLanguage): void {
    this.set({ language });
  }
  check(words: readonly string[]): Promise<readonly boolean[]> {
    this.calls.check++;
    return Promise.resolve(words.map((w) => w !== 'teh'));
  }
  suggest(): Promise<readonly string[]> {
    this.calls.suggest++;
    return Promise.resolve(['the']);
  }
  learn(word: string): Promise<void> {
    this.calls.learn++;
    if (this.learnFails) return Promise.reject(this.learnFails);
    this.setWords([...this.words, word].sort());
    return Promise.resolve();
  }
  unlearn(word: string): Promise<void> {
    this.setWords(this.words.filter((w) => w !== word));
    return Promise.resolve();
  }
  learned(): readonly string[] {
    return this.words;
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('the language a project without one is checked in', () => {
  it('is the app language, English as American English', () => {
    expect(spellLanguageFor('en')).toBe('en-US');
    expect(spellLanguageFor('es')).toBe('es');
    expect(spellLanguageFor('de')).toBe('de');
    expect(spellLanguageFor('fr')).toBe('fr');
    expect(spellLanguageFor('de-AT')).toBe('de');
    expect(spellLanguageFor('')).toBe('en-US');
    expect(spellLanguageFor('ja')).toBe('en-US');
    expect(spellLanguageFor(null)).toBe('en-US');
  });

  it('checks LaTeX sources only', () => {
    expect(['main.tex', 'ch/intro.TEX', 'old.ltx'].every(isLatexPath)).toBe(true);
    expect(['refs.bib', 'notes.txt', 'style.sty', 'main.tex.bak'].some(isLatexPath)).toBe(false);
  });
});

describe("the editors' SpellingSource", () => {
  it('changes its key exactly when the language, the ready state or the learned words change', () => {
    const spelling = new FakeSpelling();
    const source = new ProjectSpellingSource(spelling);
    const stop = source.start();
    const keys: string[] = [];
    source.subscribe(() => keys.push(source.key));
    const first = source.key;

    spelling.set({ status: 'loading' });
    spelling.set({ progress: { loaded: 10, total: 100 } });
    spelling.set({ progress: { loaded: 90, total: 100 } });
    expect(source.key).toBe(first); // still not ready: every answer is "right" either way
    spelling.set({ status: 'ready', progress: null });
    expect(keys).toHaveLength(1);
    spelling.changed(); // a notice that changed nothing
    expect(keys).toHaveLength(1);
    spelling.setWords(['kubernetes']);
    expect(keys).toHaveLength(2);
    spelling.setLanguage('de');
    expect(keys).toHaveLength(3);
    spelling.set({ status: 'unavailable' });
    expect(keys).toHaveLength(4);
    spelling.set({ status: 'off' });
    expect(keys).toHaveLength(4); // not ready, as before
    expect(new Set([first, ...keys]).size).toBe(5);

    stop();
    spelling.setLanguage('fr');
    expect(keys).toHaveLength(4);
  });

  it('passes checks, suggestions and learned words to the session, and reads nothing on its own', async () => {
    const spelling = new FakeSpelling();
    spelling.set({ status: 'ready' });
    const source = new ProjectSpellingSource(spelling);
    source.start();
    expect(spelling.calls).toEqual({ check: 0, suggest: 0, learn: 0 });
    expect(await source.check(['teh', 'the'])).toEqual([false, true]);
    expect(await source.suggest('teh')).toEqual(['the']);
    const before = source.key;
    source.learn('teh');
    await flush();
    expect(spelling.learned()).toEqual(['teh']);
    expect(source.key).not.toBe(before);
    expect(spelling.calls).toEqual({ check: 1, suggest: 1, learn: 1 });
  });

  it('says why a word was not learned, and gives its marks back with a new key', async () => {
    const spelling = new FakeSpelling();
    spelling.set({ status: 'ready' });
    spelling.learnFails = new PersonalWordError(`at most ${MAX_PERSONAL_WORDS} personal words`);
    const source = new ProjectSpellingSource(spelling);
    source.start();
    const said: [string, string][] = [];
    source.onRefused((word, why) => said.push([word, why]));
    const before = source.key;
    source.learn('teh');
    await flush();
    expect(said).toEqual([['teh', 'full']]);
    expect(source.key).not.toBe(before);
  });

  it('names each refusal', () => {
    expect(refusalOf('teh', new PersonalWordError('full'))).toBe('full');
    expect(refusalOf('x'.repeat(101), new PersonalWordError('long'))).toBe('tooLong');
    expect(refusalOf('two words', new PersonalWordError('space'))).toBe('characters');
    expect(refusalOf('teh', new Error('IndexedDB is gone'))).toBe('failed');
  });
});

describe('the loading percentage', () => {
  it('is shown only when the size is known', () => {
    expect(percentOf(null)).toBeNull();
    expect(percentOf({ loaded: 5, total: null })).toBeNull();
    expect(percentOf({ loaded: 5, total: 0 })).toBeNull();
    expect(percentOf({ loaded: 50, total: 200 })).toBe(25);
    expect(percentOf({ loaded: 300, total: 200 })).toBe(100);
  });
});

describe('the lazy engine port', () => {
  const engine: SpellCheckPort = { open: (language) => Promise.resolve({ language, check: () => Promise.resolve([]), suggest: () => Promise.resolve([]), close: () => undefined }) };

  it('imports the engine on the first open only, once', async () => {
    let imports = 0;
    const port = lazySpellCheck(() => {
      imports++;
      return Promise.resolve({ createHunspellSpellCheck: () => engine });
    });
    expect(imports).toBe(0);
    expect((await port.open('de')).language).toBe('de');
    expect((await port.open('fr')).language).toBe('fr');
    expect(imports).toBe(1);
  });

  it('answers a failed import with SpellUnavailableError, and imports again on the next open', async () => {
    let imports = 0;
    const port = lazySpellCheck(() => {
      imports++;
      return imports === 1 ? Promise.reject(new TypeError('Failed to fetch dynamically imported module')) : Promise.resolve({ createHunspellSpellCheck: () => engine });
    });
    await expect(port.open('en-US')).rejects.toBeInstanceOf(SpellUnavailableError);
    expect((await port.open('en-US')).language).toBe('en-US');
    expect(imports).toBe(2);
  });
});

describe("the device's switch", () => {
  it('is on by default and kept as stored', () => {
    expect(DEFAULT_EDITOR_SETTINGS.spellCheck).toBe(true);
    expect(parseEditorSettings('{"spellCheck":false}').spellCheck).toBe(false);
    expect(parseEditorSettings('{"spellCheck":"no"}').spellCheck).toBe(true);
    // Settings stored before spell check existed: on.
    expect(parseEditorSettings('{"v":1,"keyBindings":"vim","fontSize":14,"lineWrapping":true,"completion":true}').spellCheck).toBe(true);
  });
});

describe('the Licenses page', () => {
  const entries = licenseEntries();

  it('lists every entry of the adapter, then the Emacs key bindings', () => {
    expect(entries.map((e) => e.name)).toEqual([...SPELL_LICENSES.map((l) => l.package), '@replit/codemirror-emacs']);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });

  it("shows each notice exactly as the adapter's file holds it", () => {
    for (const license of SPELL_LICENSES) {
      const entry = entries.find((e) => e.name === license.package);
      if (license.notices === null) {
        expect(entry?.notices).toBeNull();
        continue;
      }
      expect(entry?.notices?.map((n) => n.file)).toEqual(license.notices);
      for (const notice of entry?.notices ?? []) {
        expect(notice.text).toBe(readFileSync(join(root, 'libs', 'spell-hunspell', notice.file), 'utf8'));
        expect(notice.text.length).toBeGreaterThan(100);
      }
    }
  });

  it('says honestly which notices are still missing', () => {
    expect(missingNotices).toEqual(MISSING_NOTICES);
    expect(entries.filter((e) => e.notices === null).map((e) => e.name)).toEqual([...MISSING_NOTICES]);
  });

  it('reads the Emacs MIT notice out of the file that keeps it', () => {
    const emacs = emacsEntry();
    expect(emacs.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(emacs.license).toBe('MIT');
    expect(emacs.copyright).toMatch(/^Copyright \(C\) .*Marijn Haverbeke/);
    const text = emacs.notices?.[0]?.text ?? '';
    expect(text.startsWith('MIT License\n')).toBe(true);
    expect(text.endsWith('THE SOFTWARE.')).toBe(true);
    expect(text).toContain('Permission is hereby granted, free of charge');
    expect(text).not.toMatch(/^\s*\*/m);
    expect(() => emacsEntry('no notice here')).toThrow();
  });

  it('fails the build when a notice file the adapter lists is not there', () => {
    expect(() => licenseEntries({})).toThrow(/is not in libs\/spell-hunspell/);
  });
});
