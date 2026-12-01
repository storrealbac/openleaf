// Editor aids (app/features/editor-aids): the completion source from the project
// index, the editor settings kept on the device, the symbol catalog and its search,
// and the window-level shortcuts. The screens are tested end to end
// (tests/e2e/100 to 105).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BibEntry, IndexedLabel, ProjectIndex } from '@core/application';
import { describe, expect, it } from 'vitest';
import { ProjectCompletion, citationItem, familyName, plain } from '../app/features/editor-aids/completion';
import {
  DEFAULT_EDITOR_SETTINGS,
  EDITOR_SETTINGS_KEY,
  EditorSettingsStore,
  parseEditorSettings,
  type SettingsStorage,
  type StorageEvents,
} from '../app/features/editor-aids/settings';
import { windowShortcut, type ShortcutKey } from '../app/features/editor-aids/shortcuts';
import { SYMBOLS } from '../app/features/editor-aids/symbol-catalog';
import { SYMBOL_CATEGORIES, commandOf, fold, searchSymbols } from '../app/features/editor-aids/symbols';

// ---------------------------------------------------------------------------------------
// Completion

type Entry = BibEntry & { path: string };
type File = { path: string; kind: 'text' | 'binary' };

function fakeIndex(initial: { labels?: IndexedLabel[]; citations?: Entry[]; files?: File[] } = {}) {
  let labels: readonly IndexedLabel[] = Object.freeze(initial.labels ?? []);
  let citations: readonly Entry[] = Object.freeze(initial.citations ?? []);
  let files: readonly File[] = Object.freeze(initial.files ?? []);
  const listeners = new Set<() => void>();
  const reads = { labels: 0, citations: 0, files: 0 };
  const index: ProjectIndex = {
    labels: () => (reads.labels++, labels),
    citations: () => (reads.citations++, citations),
    files: () => (reads.files++, files),
    duplicateLabels: () => [],
    onChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    ready: () => true,
  };
  return {
    index,
    reads,
    listeners,
    set(next: { labels?: IndexedLabel[]; citations?: Entry[]; files?: File[] }) {
      if (next.labels) labels = Object.freeze(next.labels);
      if (next.citations) citations = Object.freeze(next.citations);
      if (next.files) files = Object.freeze(next.files);
      for (const l of [...listeners]) l();
    },
  };
}

const label = (key: string, path: string, line: number, context: string): IndexedLabel => ({ key, path, line, context });
const entry = (key: string, authors: string[], year: string | null, title: string | null, path = 'refs.bib', line = 1): Entry => ({ key, type: 'book', authors, year, title, line, path });

describe('ProjectCompletion', () => {
  const files: File[] = [
    { path: 'main.tex', kind: 'text' },
    { path: 'chapters/intro.tex', kind: 'text' },
    { path: 'chapters/notes.txt', kind: 'text' },
    { path: 'refs.bib', kind: 'text' },
    { path: 'more/extra.bib', kind: 'text' },
    { path: 'figures/quokka.png', kind: 'binary' },
    { path: 'figures/plot.PDF', kind: 'binary' },
    { path: 'figures/photo.jpeg', kind: 'binary' },
    { path: 'data.zip', kind: 'binary' },
  ];

  it('offers labels as key, context and place', () => {
    const { index } = fakeIndex({ labels: [label('sec:intro', 'chapters/intro.tex', 3, 'Introduction')] });
    expect(new ProjectCompletion(index).labels()).toEqual([{ label: 'sec:intro', detail: 'Introduction', info: 'chapters/intro.tex:3' }]);
  });

  it('offers citations with author, year and title in detail and the rest in info', () => {
    const { index } = fakeIndex({
      citations: [
        entry('knuth84', ['Donald E. Knuth'], '1984', 'The TeXbook', 'refs.bib', 12),
        entry('two', ['Ada Marlow', 'Bea Whitfield'], '2020', 'Quokkas'),
        entry('many', ['A One', 'B Two', 'C Three'], null, null),
        entry('others', ['Ada Marlow', 'et al.'], '1999', 'Wallabies'),
      ],
    });
    const items = new ProjectCompletion(index).citations();
    expect(items[0]).toEqual({ label: 'knuth84', detail: 'Knuth, 1984. The TeXbook', info: 'Donald E. Knuth · @book · refs.bib:12' });
    expect(items[1]?.detail).toBe('Marlow & Whitfield, 2020. Quokkas');
    expect(items[2]?.detail).toBe('One et al.');
    expect(items[3]?.detail).toBe('Marlow et al., 1999. Wallabies');
  });

  it('keeps text from the files plain and short', () => {
    const long = 'T'.repeat(500);
    const item = citationItem(entry('k', ['X\u0007 Y'], '2001', `${long}\nmore`));
    expect(item.detail?.length).toBeLessThanOrEqual(120);
    expect(item.detail).toBe(item.detail?.replace(/\p{Cc}/gu, ''));
    expect(item.info?.length).toBeLessThanOrEqual(400);
    expect(plain('a\n\tb  c', 10)).toBe('a b c');
    expect(familyName('Knuth, Donald E.')).toBe('Knuth');
  });

  it('lists files by kind, as paths from the project root, sorted', () => {
    const { index } = fakeIndex({ files });
    const c = new ProjectCompletion(index);
    expect(c.files('graphics').map((i) => i.label)).toEqual(['figures/photo.jpeg', 'figures/plot.PDF', 'figures/quokka.png']);
    expect(c.files('tex').map((i) => i.label)).toEqual(['chapters/intro.tex', 'main.tex']);
    expect(c.files('bib').map((i) => i.label)).toEqual(['more/extra.bib', 'refs.bib']);
  });

  it('leaves the file being edited out of its own .tex list, one view per path', () => {
    const { index } = fakeIndex({ files });
    const c = new ProjectCompletion(index);
    const main = c.forFile('main.tex');
    expect(c.forFile('main.tex')).toBe(main);
    expect(main.files('tex').map((i) => i.label)).toEqual(['chapters/intro.tex']);
    expect(main.files('tex')).toBe(main.files('tex'));
    expect(c.forFile('refs.bib').files('tex')).toBe(c.files('tex'));
    expect(main.files('bib')).toBe(c.files('bib'));
    expect(main.labels()).toBe(c.labels());
  });

  it('hands out the same arrays while the index has not changed, new ones when it has', () => {
    const idx = fakeIndex({ labels: [label('a', 'main.tex', 1, '')], citations: [entry('k', [], null, null)], files });
    const c = new ProjectCompletion(idx.index);
    const view = c.forFile('main.tex');
    const before = { labels: view.labels(), citations: view.citations(), tex: view.files('tex'), graphics: view.files('graphics') };
    expect(view.labels()).toBe(before.labels);
    expect(view.citations()).toBe(before.citations);
    expect(view.files('tex')).toBe(before.tex);
    expect(view.files('graphics')).toBe(before.graphics);
    // A collaborator's label arrives (after the index's pause): offered the next time a list opens.
    idx.set({ labels: [label('a', 'main.tex', 1, ''), label('fig:new', 'main.tex', 9, 'A new figure')] });
    expect(view.labels()).not.toBe(before.labels);
    expect(view.labels().map((i) => i.label)).toEqual(['a', 'fig:new']);
    expect(view.citations()).toBe(before.citations);
  });

  it('listens to the index while started, and forgets the views of files that are gone', () => {
    const idx = fakeIndex({ files });
    const c = new ProjectCompletion(idx.index);
    const stop = c.start();
    expect(idx.listeners.size).toBe(1);
    const old = c.forFile('chapters/intro.tex');
    idx.set({ files: files.filter((f) => f.path !== 'chapters/intro.tex') });
    expect(c.forFile('chapters/intro.tex')).not.toBe(old);
    stop();
    expect(idx.listeners.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------
// Settings

class MemoryStorage implements SettingsStorage {
  readonly map = new Map<string, string>();
  writes = 0;
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.writes++;
    this.map.set(key, value);
  }
}

class Events implements StorageEvents {
  readonly listeners = new Set<(e: { key: string | null }) => void>();
  addEventListener(_: 'storage', l: (e: { key: string | null }) => void) {
    this.listeners.add(l);
  }
  removeEventListener(_: 'storage', l: (e: { key: string | null }) => void) {
    this.listeners.delete(l);
  }
  fire(key: string | null) {
    for (const l of [...this.listeners]) l({ key });
  }
}

describe('editor settings', () => {
  it('starts from the defaults', () => {
    expect(new EditorSettingsStore(new MemoryStorage()).get()).toEqual({ keyBindings: 'default', fontSize: 14, lineWrapping: true, completion: true, spellCheck: true, mode: 'source' });
    expect(new EditorSettingsStore(null).get()).toBe(DEFAULT_EDITOR_SETTINGS);
  });

  it('falls back field by field on an invalid stored value', () => {
    expect(parseEditorSettings('{"keyBindings":"sublime","fontSize":400,"lineWrapping":"yes","completion":false}')).toEqual({
      keyBindings: 'default',
      fontSize: 14,
      lineWrapping: true,
      completion: false,
      spellCheck: true,
      mode: 'source',
    });
    expect(parseEditorSettings('{"keyBindings":"vim","fontSize":15.5}')).toMatchObject({ keyBindings: 'vim', fontSize: 14 });
    // A user's "off" for spell check survives; a value that is not a boolean is on.
    expect(parseEditorSettings('{"spellCheck":false}').spellCheck).toBe(false);
    expect(parseEditorSettings('{"spellCheck":"no"}').spellCheck).toBe(true);
    for (const raw of ['not json', '[]', 'null', '42', '"vim"', '{"fontSize":null}']) expect(parseEditorSettings(raw)).toEqual(DEFAULT_EDITOR_SETTINGS);
  });

  it('keeps the editing mode (M4h): visual or source, anything else is source', () => {
    expect(parseEditorSettings('{"mode":"visual"}')).toEqual({ ...DEFAULT_EDITOR_SETTINGS, mode: 'visual' });
    for (const mode of ['"rich"', '"Visual"', 'true', '1', 'null']) expect(parseEditorSettings(`{"mode":${mode},"fontSize":18}`)).toEqual({ ...DEFAULT_EDITOR_SETTINGS, fontSize: 18 });
    const storage = new MemoryStorage();
    const store = new EditorSettingsStore(storage);
    store.set({ mode: 'visual' });
    expect(new EditorSettingsStore(storage).get().mode).toBe('visual');
    expect(storage.getItem(EDITOR_SETTINGS_KEY)).toContain('"mode":"visual"');
  });

  it('keeps a change in storage and tells its listeners once', () => {
    const storage = new MemoryStorage();
    const store = new EditorSettingsStore(storage);
    let calls = 0;
    store.subscribe(() => calls++);
    const before = store.get();
    store.set({ keyBindings: 'vim', fontSize: 18 });
    expect(store.get()).toEqual({ ...DEFAULT_EDITOR_SETTINGS, keyBindings: 'vim', fontSize: 18 });
    expect(store.get()).not.toBe(before);
    expect(calls).toBe(1);
    expect(new EditorSettingsStore(storage).get()).toEqual(store.get());
    // The same values again: nothing changes, nobody is told.
    const same = store.get();
    store.set({ keyBindings: 'vim' });
    expect(store.get()).toBe(same);
    expect(calls).toBe(1);
    // An invalid value through set is refused like a stored one.
    store.set({ fontSize: 400 });
    expect(store.get().fontSize).toBe(14);
  });

  it('picks up another tab’s change from the storage event, while subscribed', () => {
    const storage = new MemoryStorage();
    const events = new Events();
    const store = new EditorSettingsStore(storage, events);
    expect(events.listeners.size).toBe(0);
    let calls = 0;
    const off = store.subscribe(() => calls++);
    expect(events.listeners.size).toBe(1);
    storage.map.set(EDITOR_SETTINGS_KEY, JSON.stringify({ v: 1, keyBindings: 'emacs', fontSize: 20, lineWrapping: false, completion: true }));
    events.fire('ui-theme');
    expect(calls).toBe(0);
    events.fire(EDITOR_SETTINGS_KEY);
    expect(store.get()).toMatchObject({ keyBindings: 'emacs', fontSize: 20, lineWrapping: false });
    expect(calls).toBe(1);
    storage.map.clear();
    events.fire(null);
    expect(store.get()).toEqual(DEFAULT_EDITOR_SETTINGS);
    off();
    expect(events.listeners.size).toBe(0);
  });

  it('lasts for the page when storage throws', () => {
    const broken: SettingsStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    const store = new EditorSettingsStore(broken);
    expect(store.get()).toEqual(DEFAULT_EDITOR_SETTINGS);
    store.set({ lineWrapping: false });
    expect(store.get().lineWrapping).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------
// Symbols

const locales = join(import.meta.dirname, '../../../libs/i18n/locales');
const namesIn = (lang: string): Record<string, string> =>
  (JSON.parse(readFileSync(join(locales, lang, 'editor.json'), 'utf8')) as { editorAids: { symbols: { names: Record<string, string> } } }).editorAids.symbols.names;

describe('the symbol catalog', () => {
  it('has a unique key per symbol, a name in every language, and every category', () => {
    const ids = SYMBOLS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const lang of ['en', 'es', 'de', 'fr']) {
      const names = namesIn(lang);
      expect(Object.keys(names).sort()).toEqual([...ids].sort());
    }
    expect(new Set(SYMBOLS.map((s) => s.category))).toEqual(new Set(SYMBOL_CATEGORIES));
  });

  it('puts the cursor inside the text it inserts', () => {
    for (const s of SYMBOLS) {
      if ('cursorOffset' in s) {
        expect(s.cursorOffset).toBeGreaterThanOrEqual(0);
        expect(s.cursorOffset).toBeLessThanOrEqual(s.insert.length);
      }
    }
    const frac = SYMBOLS.find((s) => s.id === 'frac');
    expect(frac && frac.insert.slice(0, 'cursorOffset' in frac ? frac.cursorOffset : 0)).toBe('\\frac{');
    const matrix = SYMBOLS.find((s) => s.id === 'pmatrix');
    expect(matrix && matrix.insert.slice(0, 'cursorOffset' in matrix ? matrix.cursorOffset : 0)).toBe('\\begin{pmatrix}\n  ');
  });

  it('shows each glyph as one visible piece of text, never a LaTeX command', () => {
    for (const s of SYMBOLS) {
      expect(s.glyph.trim()).not.toBe('');
      expect(s.glyph).not.toContain('\\');
    }
  });
});

describe('searchSymbols', () => {
  const search = (lang: string, q: string) => {
    const names = namesIn(lang);
    return searchSymbols(SYMBOLS, q, (s) => names[s.id] ?? '').map((s) => s.id);
  };

  it('finds α by its name in the user’s language and by its command, with or without the backslash', () => {
    expect(search('es', 'alfa')[0]).toBe('alpha');
    expect(search('en', 'alpha')[0]).toBe('alpha');
    expect(search('es', 'alpha')[0]).toBe('alpha');
    expect(search('de', '\\alpha')[0]).toBe('alpha');
    expect(search('fr', 'ALPHA')[0]).toBe('alpha');
  });

  it('ignores accents and case in names', () => {
    expect(search('fr', 'beta')[0]).toBe('beta');
    expect(search('es', 'epsilon')).toContain('epsilon');
    expect(search('de', 'grosses')).toEqual([]);
    expect(search('de', 'großes omega')[0]).toBe('capOmega');
    expect(fold('Bêta’s')).toBe("beta's");
  });

  it('ranks an exact command first, then commands that start with the query, then names', () => {
    const results = search('en', '\\le');
    expect(results.slice(0, 2)).toEqual(['leq', 'leqslant']);
    expect(results).toContain('leftarrow');
    expect(search('en', 'in')[0]).toBe('in');
    expect(search('en', 'frac')[0]).toBe('frac');
    expect(search('en', 'fraction')).toEqual(expect.arrayContaining(['frac', 'dfrac']));
  });

  it('finds nothing for an empty or unknown query', () => {
    expect(search('en', '   ')).toEqual([]);
    expect(search('en', 'zzzz')).toEqual([]);
  });

  it('shows constructs by a short command', () => {
    const matrix = SYMBOLS.find((s) => s.id === 'pmatrix');
    expect(matrix && commandOf(matrix)).toBe('\\begin{pmatrix}');
    expect(search('en', 'pmatrix')[0]).toBe('pmatrix');
  });
});

// ---------------------------------------------------------------------------------------
// The window-level shortcuts

const key = (k: string, mods: Partial<Omit<ShortcutKey, 'key'>> = {}): ShortcutKey => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });

describe('windowShortcut', () => {
  it('keeps every documented shortcut', () => {
    expect(windowShortcut(key('s', { ctrlKey: true }))).toBe('compile');
    expect(windowShortcut(key('s', { metaKey: true }))).toBe('compile');
    expect(windowShortcut(key('Enter', { ctrlKey: true }))).toBe('compile');
    expect(windowShortcut(key('Enter', { metaKey: true }))).toBe('compile');
    expect(windowShortcut(key('k', { ctrlKey: true }))).toBe('palette');
    expect(windowShortcut(key('k', { metaKey: true }))).toBe('palette');
    expect(windowShortcut(key('P', { ctrlKey: true, shiftKey: true }))).toBe('palette');
    expect(windowShortcut(key('p', { metaKey: true, shiftKey: true }))).toBe('palette');
    // Caps Lock on.
    expect(windowShortcut(key('S', { ctrlKey: true }))).toBe('compile');
  });

  it('leaves the editor’s and the browser’s keys alone', () => {
    // CodeMirror's delete line.
    expect(windowShortcut(key('K', { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(windowShortcut(key('S', { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(windowShortcut(key('s', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(windowShortcut(key('Enter', { ctrlKey: true, shiftKey: true }))).toBeNull();
    // The editor's "show in PDF".
    expect(windowShortcut(key('Enter', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(windowShortcut(key('k', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(windowShortcut(key('p', { ctrlKey: true }))).toBeNull();
    expect(windowShortcut(key('p', { ctrlKey: true, shiftKey: true, altKey: true }))).toBeNull();
    // No modifier.
    expect(windowShortcut(key('s'))).toBeNull();
    expect(windowShortcut(key('Enter'))).toBeNull();
  });
});
