import { describe, expect, it } from 'vitest';
import type { ProjectDocument, ProjectDocumentPort, ProjectSettings } from '../../ports/project-document';
import { registrar, type ContractOptions } from './helpers';
import { PROJECT_DOCUMENT_HISTORY_CASES, historyCases } from './project-document-history';
import { PROJECT_DOCUMENT_LINK_CASES, linkCases } from './project-document-links';
import { PROJECT_DOCUMENT_LIVE_CASES, liveCases } from './project-document-live';
import { PROJECT_DOCUMENT_SPELL_CASES, spellCases } from './project-document-spell';
import { PROJECT_DOCUMENT_REVIEW_CASES, reviewCases, type EditText } from './project-document-review';
import { PROJECT_DOCUMENT_VERSION_CASES, versionAndMergeCases } from './project-document-versions';

const SETTINGS: ProjectSettings = { name: 'Thesis', mainFile: 'main.tex', engine: 'pdflatex' };
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

type ChangeEvent = { paths: ReadonlySet<string>; settings: boolean };

function record(doc: ProjectDocument): ChangeEvent[] {
  const events: ChangeEvent[] = [];
  doc.onChange((e) => events.push({ paths: new Set(e.paths), settings: e.settings }));
  return events;
}

/** Every path any event touched, and whether any event touched settings. */
function touched(events: readonly ChangeEvent[]): { paths: string[]; settings: boolean } {
  const paths = new Set<string>();
  for (const e of events) for (const p of e.paths) paths.add(p);
  return { paths: [...paths].sort(), settings: events.some((e) => e.settings) };
}

function snapshot(doc: ProjectDocument) {
  const files = [...doc.listFiles()].sort(([a], [b]) => a.localeCompare(b));
  return {
    settings: doc.getSettings(),
    files,
    texts: files.filter(([, e]) => e.kind === 'text').map(([p]) => [p, doc.readText(p)]),
  };
}

export interface ProjectDocumentContractOptions extends ContractOptions {
  /**
   * Edits part of a text file the way an editor does (a local change of part of
   * the text, so review anchors move as while people type). The review cases
   * (M4b) need it; without it they fail.
   */
  editText?: EditText;
}

/**
 * Registers the ProjectDocumentPort contract. Every ProjectDocumentPort adapter
 * must pass it. `factory` is called at least once per test; documents encoded by
 * one port instance must decode in another. The M2 cases (versions and merge)
 * are named in PROJECT_DOCUMENT_VERSION_CASES, the M3b cases (updates and
 * presence) in PROJECT_DOCUMENT_LIVE_CASES, the M4a cases (history) in
 * PROJECT_DOCUMENT_HISTORY_CASES, the M4b cases (comments and track changes) in
 * PROJECT_DOCUMENT_REVIEW_CASES, the M4c cases (file links) in
 * PROJECT_DOCUMENT_LINK_CASES, the M4f case (the spell check language) in
 * PROJECT_DOCUMENT_SPELL_CASES; `options.expectedFailures` marks
 * those an adapter cannot pass yet. The presence timeout cases install Vitest
 * fake timers (Date included) for their own duration.
 */
export function projectDocumentContract(
  factory: () => ProjectDocumentPort | Promise<ProjectDocumentPort>,
  options?: ProjectDocumentContractOptions,
): void {
  describe('ProjectDocumentPort contract', () => {
    it('creates an empty document with the given settings', async () => {
      const doc = (await factory()).create(SETTINGS);
      expect(doc.getSettings()).toEqual(SETTINGS);
      expect(doc.listFiles().size).toBe(0);
    });

    it('stores text files and reads them back', async () => {
      const doc = (await factory()).create(SETTINGS);
      const body = '\\documentclass{article}\n% Grüße, 你好, emoji 🎉\n\\begin{document}\n\\end{document}\n';
      doc.createText('main.tex', body);
      doc.createText('chapters/one.tex', '');
      expect(doc.readText('main.tex')).toBe(body);
      expect(doc.readText('chapters/one.tex')).toBe('');
      expect(new Map(doc.listFiles())).toEqual(
        new Map([
          ['main.tex', { kind: 'text', encoding: 'utf-8' }],
          ['chapters/one.tex', { kind: 'text', encoding: 'utf-8' }],
        ]),
      );
    });

    it('replaces the content when createText targets an existing path', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('main.tex', 'old');
      doc.createText('main.tex', 'new');
      expect(doc.readText('main.tex')).toBe('new');
      expect(doc.listFiles().size).toBe(1);
    });

    it("remembers a text file's encoding through edits, renames and encode/decode", async () => {
      const port = await factory();
      const doc = port.create(SETTINGS);
      doc.createText('old/talk.tex', 'Universität', 'windows-1252');
      doc.createText('new.tex', 'x', 'utf-8');
      expect(doc.listFiles().get('old/talk.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
      doc.rename('old', 'slides');
      expect(doc.listFiles().get('slides/talk.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
      const decoded = (await factory()).decode(doc.encode());
      expect(decoded.listFiles().get('slides/talk.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
      expect(decoded.readText('slides/talk.tex')).toBe('Universität');
      expect(decoded.listFiles().get('new.tex')).toEqual({ kind: 'text', encoding: 'utf-8' });
    });

    it('sets the encoding again when createText replaces a file, UTF-8 when none is given', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('a.tex', 'same', 'windows-1252');
      const events = record(doc);
      doc.createText('a.tex', 'same');
      expect(doc.listFiles().get('a.tex')).toEqual({ kind: 'text', encoding: 'utf-8' });
      expect(doc.readText('a.tex')).toBe('same');
      expect(touched(events)).toEqual({ paths: ['a.tex'], settings: false });
      doc.createText('a.tex', 'other', 'windows-1252');
      expect(doc.listFiles().get('a.tex')).toEqual({ kind: 'text', encoding: 'windows-1252' });
    });

    it('stores binary references', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.setBinary('fig.png', HASH_A, 20_000_000);
      expect(doc.listFiles().get('fig.png')).toEqual({ kind: 'binary', hash: HASH_A, size: 20_000_000 });
      doc.setBinary('fig.png', HASH_B, 10);
      expect(doc.listFiles().get('fig.png')).toEqual({ kind: 'binary', hash: HASH_B, size: 10 });
    });

    it('throws when reading text from a missing path or a binary file', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.setBinary('fig.png', HASH_A, 3);
      expect(() => doc.readText('missing.tex')).toThrow();
      expect(() => doc.readText('fig.png')).toThrow();
    });

    it('renames a file, keeping its text', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('a.tex', 'A');
      doc.setBinary('img.png', HASH_A, 5);
      doc.rename('a.tex', 'b.tex');
      doc.rename('img.png', 'figures/img.png');
      expect([...doc.listFiles().keys()].sort()).toEqual(['b.tex', 'figures/img.png']);
      expect(doc.readText('b.tex')).toBe('A');
      expect(doc.listFiles().get('figures/img.png')).toEqual({ kind: 'binary', hash: HASH_A, size: 5 });
    });

    it('renames a folder prefix: every file under it moves, siblings sharing the letters stay', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('sec/a.tex', 'A');
      doc.createText('sec/deep/b.tex', 'B');
      doc.setBinary('sec/fig.png', HASH_A, 1);
      doc.createText('section.tex', 'S');
      doc.createText('sec2/c.tex', 'C');
      doc.rename('sec', 'chapters');
      expect([...doc.listFiles().keys()].sort()).toEqual([
        'chapters/a.tex',
        'chapters/deep/b.tex',
        'chapters/fig.png',
        'sec2/c.tex',
        'section.tex',
      ]);
      expect(doc.readText('chapters/a.tex')).toBe('A');
      expect(doc.readText('chapters/deep/b.tex')).toBe('B');
      expect(doc.readText('section.tex')).toBe('S');
    });

    it('throws when renaming a path that matches nothing', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('a.tex', 'A');
      expect(() => doc.rename('nope.tex', 'x.tex')).toThrow();
      expect(doc.readText('a.tex')).toBe('A');
    });

    it('removes a file or a folder prefix; removing a missing path does nothing', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('main.tex', 'M');
      doc.createText('sec/a.tex', 'A');
      doc.setBinary('sec/b.png', HASH_A, 1);
      doc.createText('section.tex', 'S');
      doc.remove('sec');
      expect([...doc.listFiles().keys()].sort()).toEqual(['main.tex', 'section.tex']);
      doc.remove('main.tex');
      expect([...doc.listFiles().keys()]).toEqual(['section.tex']);
      expect(() => doc.remove('missing.tex')).not.toThrow();
    });

    it('merges a settings patch', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.setSettings({ engine: 'xelatex' });
      expect(doc.getSettings()).toEqual({ ...SETTINGS, engine: 'xelatex' });
      doc.setSettings({ mainFile: 'thesis.tex', name: 'My thesis' });
      expect(doc.getSettings()).toEqual({ name: 'My thesis', mainFile: 'thesis.tex', engine: 'xelatex' });
    });

    it('keeps a request for LuaLaTeX as stored, through encode, decode, a version and its restore, until an engine is set', async () => {
      const port = await factory();
      // As a project saved when Openleaf offered LuaLaTeX, or imported from files that ask for it, holds it.
      const doc = port.create({ ...SETTINGS, engine: 'lualatex' });
      expect(doc.getSettings().engine).toBe('lualatex');
      const copy = port.decode(doc.encode());
      expect(copy.getSettings()).toEqual({ ...SETTINGS, engine: 'lualatex' });
      const v = copy.createVersion(1000);
      expect(copy.readVersion(v.id).settings.engine).toBe('lualatex');
      copy.setSettings({ engine: 'xelatex' });
      expect(copy.getSettings().engine).toBe('xelatex');
      copy.restoreVersion(v.id);
      expect(copy.getSettings().engine).toBe('lualatex');
      copy.destroy();
      doc.destroy();
    });

    it('does not let callers mutate settings through the returned object', async () => {
      const doc = (await factory()).create(SETTINGS);
      const s = doc.getSettings();
      s.name = 'changed';
      expect(doc.getSettings().name).toBe('Thesis');
    });

    it('reports exactly the touched paths to onChange, by the time each call returns', async () => {
      const doc = (await factory()).create(SETTINGS);
      const events = record(doc);

      doc.createText('main.tex', 'x');
      expect(touched(events)).toEqual({ paths: ['main.tex'], settings: false });

      events.length = 0;
      doc.setBinary('fig.png', HASH_A, 1);
      expect(touched(events)).toEqual({ paths: ['fig.png'], settings: false });

      events.length = 0;
      doc.createText('sec/a.tex', 'a');
      doc.createText('sec/b.tex', 'b');
      events.length = 0;
      doc.rename('sec', 'part');
      expect(touched(events)).toEqual({
        paths: ['part/a.tex', 'part/b.tex', 'sec/a.tex', 'sec/b.tex'],
        settings: false,
      });

      events.length = 0;
      doc.remove('part/a.tex');
      expect(touched(events)).toEqual({ paths: ['part/a.tex'], settings: false });

      events.length = 0;
      doc.setSettings({ engine: 'xelatex' });
      expect(touched(events)).toEqual({ paths: [], settings: true });
    });

    it('reports a folder rename touching several files as exactly one change event', async () => {
      const doc = (await factory()).create(SETTINGS);
      doc.createText('sec/a.tex', 'a');
      doc.createText('sec/b.tex', 'b');
      doc.setBinary('sec/deep/fig.png', HASH_A, 1);
      const events = record(doc);
      doc.rename('sec', 'part');
      expect(events).toHaveLength(1);
      expect([...(events[0]?.paths ?? [])].sort()).toEqual([
        'part/a.tex',
        'part/b.tex',
        'part/deep/fig.png',
        'sec/a.tex',
        'sec/b.tex',
        'sec/deep/fig.png',
      ]);
    });

    it('stops calling a listener once it unsubscribes', async () => {
      const doc = (await factory()).create(SETTINGS);
      const events: ChangeEvent[] = [];
      const off = doc.onChange((e) => events.push(e));
      doc.createText('a.tex', 'a');
      off();
      doc.createText('b.tex', 'b');
      expect(events).toHaveLength(1);
    });

    it('round-trips through encode and decode, also in another port instance', async () => {
      const port = await factory();
      const doc = port.create(SETTINGS);
      doc.createText('main.tex', '\\documentclass{article}\n🎉\n');
      doc.createText('sec/intro.tex', 'Intro');
      doc.setBinary('fig.png', HASH_A, 123);
      doc.setSettings({ engine: 'xelatex' });
      const state = doc.encode();
      expect(state).toBeInstanceOf(Uint8Array);

      const same = port.decode(state);
      expect(snapshot(same)).toEqual(snapshot(doc));

      const other = (await factory()).decode(state);
      expect(snapshot(other)).toEqual(snapshot(doc));
    });

    it('gives independent documents when the same state is decoded twice', async () => {
      const port = await factory();
      const doc = port.create(SETTINGS);
      doc.createText('main.tex', 'base');
      const state = doc.encode();
      const a = port.decode(state);
      const b = port.decode(state);
      a.createText('main.tex', 'changed in a');
      a.setSettings({ name: 'A' });
      expect(b.readText('main.tex')).toBe('base');
      expect(b.getSettings().name).toBe('Thesis');
      expect(doc.readText('main.tex')).toBe('base');
    });

    it('keeps working after encode, and destroy does not throw', async () => {
      const port = await factory();
      const doc = port.create(SETTINGS);
      doc.createText('a.tex', 'a');
      doc.encode();
      doc.createText('b.tex', 'b');
      expect(port.decode(doc.encode()).readText('b.tex')).toBe('b');
      expect(() => doc.destroy()).not.toThrow();
    });

    const test = registrar(it, options, [
      ...PROJECT_DOCUMENT_VERSION_CASES,
      ...PROJECT_DOCUMENT_LIVE_CASES,
      ...PROJECT_DOCUMENT_HISTORY_CASES,
      ...PROJECT_DOCUMENT_REVIEW_CASES,
      ...PROJECT_DOCUMENT_LINK_CASES,
      ...PROJECT_DOCUMENT_SPELL_CASES,
    ]);
    describe('versions and merge', () => {
      versionAndMergeCases(test, factory);
    });
    describe('updates and presence', () => {
      liveCases(test, factory);
    });
    describe('history', () => {
      historyCases(test, factory);
    });
    describe('review', () => {
      reviewCases(test, factory, options?.editText);
    });
    describe('file links', () => {
      linkCases(test, factory);
    });
    describe('spell check language', () => {
      spellCases(test, factory);
    });
  });
}
