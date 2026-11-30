// Spell check in the app (app/features/spelling, app/composition/spelling.ts): the language a
// project without one is checked in, the editors' SpellingSource and its key, the lazy engine
// port, the device switch's stored value, and what the Licenses page shows. The screens are
// tested as stories and end to end (tests/e2e/110 to 115).
import { createHash } from 'node:crypto';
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
import { COMPONENTS } from '../app/features/spelling/components';
import { emacsEntry, isCopyrightLine, LICENSE_GROUPS, licenseEntries, licensePage, textKey } from '../app/features/spelling/licenses';
import { DEFAULT_SOURCE_REPOSITORY_URL, SOURCE_REPOSITORY_URL, sourceRepositoryUrlFrom } from '../app/features/spelling/source-repository';
import thirdParty from '../app/features/spelling/third-party.generated.json';
import { percentOf } from '../app/features/spelling/SpellingSettings';
import { ProjectSpellingSource, refusalOf } from '../app/features/spelling/source';
import { MATH_LICENSES, MISSING_MATH_NOTICES } from '../../../libs/math/src/licenses';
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

  it('lists every entry of the adapter in its order, the Emacs key bindings, the components and the npm packages, grouped', () => {
    const spell = entries.filter((e) => e.group === 'spelling' || e.group === 'builtIn');
    expect(spell.map((e) => e.name)).toEqual(SPELL_LICENSES.filter((l) => l.kind === 'package').map((l) => l.package).concat(SPELL_LICENSES.filter((l) => l.kind === 'built-in').map((l) => l.package)));
    expect(entries.filter((e) => e.name === '@replit/codemirror-emacs')).toHaveLength(1);
    for (const c of COMPONENTS) expect(entries.some((e) => e.id === c.id)).toBe(true);
    const npm = thirdParty.packages.filter((p) => !p.ownEntry);
    for (const p of npm) expect(entries.some((e) => e.name === p.name && e.version === p.version)).toBe(true);
    for (const m of MATH_LICENSES) expect(entries.find((e) => e.name === m.package)?.group).toBe('editor');
    expect(entries).toHaveLength(COMPONENTS.length + 1 + MATH_LICENSES.length + npm.length + SPELL_LICENSES.length);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
    const groups = entries.map((e) => LICENSE_GROUPS.indexOf(e.group));
    expect(groups).toEqual([...groups].sort((a, b) => a - b));
    expect(entries[0]?.name).toBe('Openleaf');
  });

  it('shows the app’s own licence, the AGPL text of the repository, with the owner’s copyright line', () => {
    const app = entries.find((e) => e.textKey === 'app');
    expect(app?.notices?.[0]?.text).toBe(readFileSync(join(root, 'LICENSE'), 'utf8'));
    expect(app?.copyright).toBe('Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors');
  });

  it('shows each downloaded licence text as committed, with the address and SHA-256 it was taken from', () => {
    // The owner's decision of 2026-11-30: texts no package ships may be downloaded from each
    // project's own repository, each recorded with its URL and hash in the entry's note.
    const downloaded: [string, string, string][] = [
      ['musl libc', 'libs/spell-hunspell/licenses/musl/COPYRIGHT', 'f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af'],
      ['musl libc (in the TeX engine)', 'libs/spell-hunspell/licenses/musl/COPYRIGHT', 'f9bc4423732350eb0b3f7ed7e91d530298476f8fec0c6c427a1c04ade22655af'],
      ['BusyTeX, TeXlyre build', 'infra/release/licenses/texlyre-busytex-build/NOTICE', '984c51c84d462e27d93386f65a07c4e7177f18a1b2f9c8d8c4b2f343e89f0c56'],
      ['XeTeX', 'infra/release/licenses/xetex/COPYING', '5bf166af469a06c013cb1c5613cdb54007eecb37c145b3ea71bb08bf34b474ff'],
      ['TECkit', 'infra/release/licenses/teckit/LICENSING.txt', 'a152c5165bcd7ef08f4a5911517de106cbc7b2a3fb448d07923dc84ca1711bf8'],
      ['zlib', 'infra/release/licenses/zlib/LICENSE', 'e32ff4e00d9d94930537635291da39e7e612703334bf6fde8c7f1686fe8a45a2'],
      ['zziplib', 'infra/release/licenses/zziplib/COPYING.LIB', '94b03f1a60a7fd5007149530626a895a6ef5a8b9342abfd56860c5f3956f5d23'],
      ['zziplib', 'infra/release/licenses/zziplib/COPYING.MPL', 'c2aa7d58cebd24cb877bbf11d6b13a4bb7cd08b9d7db5d3037ca06c46bf4cfd8'],
      ['Biber', 'infra/release/licenses/biber/LICENSE', '1da8132a33ae111b58f18063fa00c3c6fa5abb2ad46a39970a10446edd8c790e'],
      ['xpdf', 'infra/release/licenses/xpdf/COPYING', '91df39d1816bfb17a4dda2d3d2c83b1f6f2d38d53e53e41e8f97ad5ac46a0cad'],
      ['xpdf', 'infra/release/licenses/xpdf/COPYING3', '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'],
      ['libpaper', 'infra/release/licenses/libpaper/COPYING', 'beddd5511eb0f5855091b8387d5d9e5ab29bcbd96c0345f8010d6c05ab341407'],
      ['react-remove-scroll-bar', 'infra/release/licenses/react-remove-scroll-bar/LICENSE', 'a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84'],
    ];
    for (const [name, file, sha] of downloaded) {
      const bytes = readFileSync(join(root, file));
      expect(createHash('sha256').update(bytes).digest('hex'), file).toBe(sha);
      const entry = entries.find((e) => e.name === name);
      expect(entry?.notices?.find((n) => n.file === file || n.file === file.replace(/^libs\/spell-hunspell\//, ''))?.text, `${name}: ${file}`).toBe(bytes.toString('utf8'));
      expect(entry?.note ?? '', name).toContain(sha);
    }
  });

  it('reads each npm package’s licence file out of node_modules, as it is', () => {
    for (const p of thirdParty.packages.filter((x) => !x.ownEntry && x.files.length > 0)) {
      const entry = entries.find((e) => e.name === p.name && e.version === p.version);
      expect(entry?.notices?.map((n) => n.text)).toEqual(p.files.map((f) => readFileSync(join(root, f.path), 'utf8')));
    }
  });

  it('shows a text several entries share once, without its copyright lines, and keeps each entry’s own line', () => {
    const page = licensePage(entries);
    const react = page.entries.find((e) => e.name === 'react');
    const ref = react?.notices?.[0];
    expect(ref?.text).toBeNull();
    const shared = page.texts.find((t) => t.id === ref?.textId);
    expect(shared?.usedBy).toContain('react');
    expect(shared?.usedBy.length).toBeGreaterThan(10);
    expect(shared?.text.split('\n').some((l) => isCopyrightLine(l))).toBe(false);
    expect(react?.copyright).toMatch(/Meta Platforms/);
    // Every shared text is used at least twice, and no two have the same key.
    const refs = page.entries.flatMap((e) => e.notices ?? []).map((n) => n.textId);
    for (const t of page.texts) expect(refs.filter((id) => id === t.id).length).toBeGreaterThanOrEqual(2);
    expect(new Set(page.texts.map((t) => textKey(t.text))).size).toBe(page.texts.length);
    // A text used once stays with its entry.
    const inline = page.entries.flatMap((e) => e.notices ?? []).filter((n) => n.text !== null);
    for (const n of inline) expect(page.texts.some((t) => t.id === n.textId)).toBe(false);
  });

  it('tells copyright lines from licence text', () => {
    expect(isCopyrightLine('Copyright (c) 2019 Paul Henschel')).toBe(true);
    expect(isCopyrightLine(' * Copyright 2024 Mozilla Foundation')).toBe(true);
    expect(isCopyrightLine('Copyright (C) 2007 Free Software Foundation, Inc. <https://fsf.org/>')).toBe(false);
    expect(isCopyrightLine('copyright license to reproduce, prepare Derivative Works of,')).toBe(false);
    expect(isCopyrightLine('The above copyright notice and this permission notice shall be included in')).toBe(false);
    expect(textKey('MIT\n\nCopyright (c) 1 A\n\nPermission  is\ngranted')).toBe(textKey('MIT\nCopyright 2020 B\nPermission is granted'));
  });

  it('accepts only an https address as the source repository', () => {
    expect(sourceRepositoryUrlFrom('https://example.org/a/b/')).toBe('https://example.org/a/b');
    expect(sourceRepositoryUrlFrom('http://example.org/a')).toBeNull();
    expect(sourceRepositoryUrlFrom('')).toBeNull();
    expect(sourceRepositoryUrlFrom(undefined)).toBeNull();
    expect(sourceRepositoryUrlFrom('https://user:pw@example.org/')).toBeNull();
  });

  it('links the owner’s repository unless the build names another one', () => {
    expect(DEFAULT_SOURCE_REPOSITORY_URL).toBe('https://github.com/storrealbac/openleaf');
    expect(sourceRepositoryUrlFrom(undefined, DEFAULT_SOURCE_REPOSITORY_URL)).toBe('https://github.com/storrealbac/openleaf');
    expect(sourceRepositoryUrlFrom('https://example.org/fork/', DEFAULT_SOURCE_REPOSITORY_URL)).toBe('https://example.org/fork');
    // An empty value is a build that says it has no address (a fork not published yet).
    expect(sourceRepositoryUrlFrom('', DEFAULT_SOURCE_REPOSITORY_URL)).toBeNull();
    // This run's own value: the default, unless the environment names another address.
    if (import.meta.env['VITE_SOURCE_REPOSITORY_URL'] === undefined) expect(SOURCE_REPOSITORY_URL).toBe('https://github.com/storrealbac/openleaf');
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
        expect(notice.text?.length).toBeGreaterThan(100);
      }
    }
  });

  it('says honestly which notices are still missing', () => {
    const { missing } = licensePage(entries);
    expect(missing).toEqual(entries.filter((e) => e.notices === null).map((e) => e.name));
    for (const name of [...MISSING_NOTICES, ...MISSING_MATH_NOTICES]) expect(missing).toContain(name);
    // As of 2026-11-30, none: pplib, the last one, is listed with the licence Debian's copyright file for texlive-bin records.
    expect(missing).toEqual([]);
    for (const c of COMPONENTS.filter((x) => x.notices === null)) expect(missing).toContain(c.name);
    for (const p of thirdParty.packages.filter((x) => !x.ownEntry && x.files.length === 0)) expect(missing).toContain(p.name);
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
