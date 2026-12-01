// The project index (M4e): SessionIndex on its own (with a hand-run task
// queue), then ProjectSession.index on one device, and on two devices that
// meet only through Drive. The room case is in collab-session.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scanLatex, type BibEntry } from '@core/domain';
import type { Ports, ProjectSession } from '../index';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeReferenceService,
  FakeReferenceSource,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  type MemoryProjectDocument,
} from '../testing/index';
import { createApp } from './create-app';
import { INDEX_DEBOUNCE_MS, INDEX_SLICE_CHARS, SessionIndex } from '../features/project-index/project-index';
import { inMemoryPorts } from '../testing/in-memory-ports';

const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  // performance.now stays real: the slices are timed.
  vi.useFakeTimers({ now: 1_800_000_000_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

type Entry = BibEntry & { path: string };

/** A stand-in for ProjectSession.references: entries() counted, onChange fired by hand. */
class FakeReferences {
  list: readonly Entry[] = Object.freeze([]);
  reads = 0;
  private readonly listeners = new Set<() => void>();
  entries(): readonly Entry[] {
    this.reads++;
    return this.list;
  }
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  change(list: readonly Entry[]): void {
    this.list = Object.freeze([...list]);
    for (const l of [...this.listeners]) l();
  }
  listening(): number {
    return this.listeners.size;
  }
}

/** A document with these files, an index on it, and the index's tasks run by hand. */
function harness(files: Record<string, string>, binaries: Record<string, number> = {}) {
  const doc = new MemoryProjectDocumentPort().create({ name: 'P', mainFile: 'main.tex', engine: 'pdflatex' });
  for (const [path, text] of Object.entries(files)) doc.createText(path, text);
  for (const [path, size] of Object.entries(binaries)) doc.setBinary(path, `hash-${path}`, size);
  const tasks: (() => void)[] = [];
  const refs = new FakeReferences();
  const index = new SessionIndex({ document: doc, references: refs, schedule: (t) => tasks.push(t) });
  let heard = 0;
  index.onChange(() => heard++);
  /** Runs queued tasks (and the ones they queue) until none is left; returns how many ran. */
  const runTasks = (): number => {
    let n = 0;
    for (let t = tasks.shift(); t; t = tasks.shift()) {
      t();
      n++;
    }
    return n;
  };
  const counts = () => Object.fromEntries(index.scanCounts());
  return { doc, index, refs, tasks, runTasks, heard: () => heard, counts };
}

const keysOf = (index: SessionIndex) => index.labels().map((l) => `${l.path}:${l.line}:${l.key}`);

describe('SessionIndex: what it lists', () => {
  it('every label of every text file, in file then line order, with its path and context', () => {
    const h = harness({
      'main.tex': '\\section{Intro}\\label{sec:intro}\n\\input{b}\n\\label{late}',
      'b.tex': '\\begin{figure}\\caption{Fox}\\label{fig:fox}\\end{figure}',
      'a/z.tex': 'x \\label{z}',
    });
    h.runTasks();
    expect(h.index.ready()).toBe(true);
    expect(keysOf(h.index)).toEqual(['a/z.tex:1:z', 'b.tex:1:fig:fox', 'main.tex:1:sec:intro', 'main.tex:3:late']);
    expect(h.index.labels()[1]).toEqual({ path: 'b.tex', key: 'fig:fox', line: 1, context: 'Fox' });
  });

  it('files(): every file with its kind, by path; a binary file is listed and never scanned; a .bib file is not scanned as LaTeX', () => {
    const h = harness({ 'main.tex': 'x', 'refs.bib': '@book{k, title={\\label{not-a-label}}}' }, { 'img/fox.png': 10 });
    h.runTasks();
    expect(h.index.files()).toEqual([
      { path: 'img/fox.png', kind: 'binary' },
      { path: 'main.tex', kind: 'text' },
      { path: 'refs.bib', kind: 'text' },
    ]);
    expect(h.counts()).toEqual({ 'main.tex': 1 });
    expect(h.index.labels()).toEqual([]);
  });

  it('duplicateLabels(): keys defined more than once across the project, in the order of their first definition', () => {
    const h = harness({ 'a.tex': '\\label{y}\\label{x}\\label{y}', 'b.tex': '\\label{x}\\label{only}\\label{w}', 'c.tex': '\\label{w}' });
    h.runTasks();
    expect(h.index.duplicateLabels()).toEqual(['y', 'x', 'w']);
    expect(h.index.duplicateLabels()).toBe(h.index.duplicateLabels());
  });

  it('citations() is references.entries(), the same array, parsed nowhere else', () => {
    const h = harness({ 'main.tex': 'x' });
    const list: Entry[] = [{ key: 'k', type: 'book', title: 'T', authors: [], year: null, line: 1, path: 'refs.bib' }];
    h.refs.change(list);
    expect(h.index.citations()).toBe(h.refs.list);
  });
});

describe('SessionIndex: the first build', () => {
  it('runs in slices of about INDEX_SLICE_CHARS, after the constructor returns; labels() gives what is known so far; one onChange when ready', () => {
    const files: Record<string, string> = {};
    for (let f = 0; f < 200; f++) files[`ch/${String(f).padStart(3, '0')}.tex`] = `${'\\section{S}\\label{l:%}\n'.repeat(10).replace(/%/g, () => String(f))}${'text '.repeat(400)}`;
    const t0 = performance.now();
    const h = harness(files);
    const built = performance.now() - t0;
    expect(h.index.ready()).toBe(false);
    expect(h.index.labels()).toEqual([]);
    expect(h.counts()).toEqual({});
    let slices = 0;
    let longest = 0;
    const seen: number[] = [];
    for (let t = h.tasks.shift(); t; t = h.tasks.shift()) {
      const s0 = performance.now();
      t();
      longest = Math.max(longest, performance.now() - s0);
      slices++;
      seen.push(h.index.labels().length);
      if (!h.index.ready()) expect(h.heard()).toBe(0);
    }
    const total = Object.values(files).reduce((n, t) => n + t.length, 0);
    console.info(`project-index: 200 files (${(total / 1e6).toFixed(1)} MB), 2,000 labels: index built in ${slices} tasks, longest ${longest.toFixed(1)} ms; the doc setup and constructor ${built.toFixed(1)} ms`);
    expect(slices).toBeGreaterThanOrEqual(Math.floor(total / INDEX_SLICE_CHARS));
    expect(seen.some((n) => n > 0 && n < 2000)).toBe(true);
    expect(h.index.ready()).toBe(true);
    expect(h.index.labels()).toHaveLength(2000);
    expect(h.heard()).toBe(1);
    expect(Object.values(h.counts()).every((n) => n === 1)).toBe(true);
    expect(Object.keys(h.counts())).toHaveLength(200);
    // The citations are read in the build too, so the first list does not parse on the caller's path.
    expect(h.refs.reads).toBe(1);
    // The list opens fast: building it once, then the same array.
    const l0 = performance.now();
    h.doc.setText('ch/000.tex', '\\label{changed}');
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS);
    const labels = h.index.labels();
    const listMs = performance.now() - l0;
    console.info(`project-index: rescan of one file and a new list of ${labels.length} labels in ${listMs.toFixed(2)} ms`);
    expect(listMs).toBeLessThan(50);
  });

  it('a project with nothing to scan is ready after one task (the one that reads the references)', () => {
    const h = harness({ 'refs.bib': '' }, { 'a.png': 1 });
    expect(h.index.ready()).toBe(false);
    expect(h.runTasks()).toBe(2);
    expect(h.index.ready()).toBe(true);
    expect(h.refs.reads).toBe(1);
  });

  it('a file edited before the build reaches it is scanned once; one removed is skipped', () => {
    const files: Record<string, string> = {};
    for (let f = 0; f < 20; f++) files[`f${String(f).padStart(2, '0')}.tex`] = `\\label{k${f}}${'x'.repeat(INDEX_SLICE_CHARS / 4)}`;
    const h = harness(files);
    h.tasks.shift()?.();
    h.doc.setText('f19.tex', '\\label{edited}');
    h.doc.remove('f18.tex');
    h.runTasks();
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS * 2);
    expect(h.counts()['f19.tex']).toBe(1);
    expect(h.counts()['f18.tex']).toBeUndefined();
    expect(keysOf(h.index).at(-1)).toBe('f19.tex:1:edited');
    expect(keysOf(h.index)).not.toContain('f18.tex:1:k18');
  });
});

describe('SessionIndex: staying current', () => {
  it('an edit scans that file only, once, 300 ms after the last keystroke; typing in one file never scans another', () => {
    const h = harness({ 'a.tex': '\\label{a}\n', 'b.tex': '\\label{b}\n', 'c.tex': '\\label{c}\n' });
    h.runTasks();
    const before = h.heard();
    for (let i = 0; i < 20; i++) {
      h.doc.editText('a.tex', h.doc.readText('a.tex').length, 0, i === 10 ? '\\label{new}' : 'x');
      vi.advanceTimersByTime(INDEX_DEBOUNCE_MS - 50);
    }
    expect(h.counts()).toEqual({ 'a.tex': 1, 'b.tex': 1, 'c.tex': 1 });
    expect(keysOf(h.index)).not.toContain('a.tex:2:new');
    vi.advanceTimersByTime(50);
    expect(h.counts()).toEqual({ 'a.tex': 2, 'b.tex': 1, 'c.tex': 1 });
    expect(keysOf(h.index)).toContain('a.tex:2:new');
    expect(h.heard()).toBe(before + 1);
    // Two files typed in: each scanned once, after its own pause.
    h.doc.editText('b.tex', 0, 0, 'y');
    vi.advanceTimersByTime(200);
    h.doc.editText('c.tex', 0, 0, 'z');
    vi.advanceTimersByTime(100);
    expect(h.counts()).toEqual({ 'a.tex': 2, 'b.tex': 2, 'c.tex': 1 });
    vi.advanceTimersByTime(200);
    expect(h.counts()).toEqual({ 'a.tex': 2, 'b.tex': 2, 'c.tex': 2 });
  });

  it('an edit that changes no label keeps the same arrays and tells nobody', () => {
    const h = harness({ 'a.tex': 'x \\label{a}\nbody' });
    h.runTasks();
    const [labels, files, heard] = [h.index.labels(), h.index.files(), h.heard()];
    h.doc.editText('a.tex', h.doc.readText('a.tex').length, 0, ' more words');
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS);
    expect(h.counts()['a.tex']).toBe(2);
    expect(h.index.labels()).toBe(labels);
    expect(h.index.files()).toBe(files);
    expect(h.heard()).toBe(heard);
  });

  it('labels(), files(), citations() and duplicateLabels() return the same array while nothing changed, a new one after', () => {
    const h = harness({ 'a.tex': '\\label{a}' });
    h.runTasks();
    const take = () => [h.index.labels(), h.index.files(), h.index.citations(), h.index.duplicateLabels()] as const;
    const first = take();
    expect(take()).toEqual(first);
    take().forEach((x, i) => expect(x).toBe(first[i]));
    h.doc.setText('a.tex', '\\label{b}');
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS);
    expect(h.index.labels()).not.toBe(first[0]);
    expect(h.index.files()).toBe(first[1]);
    h.doc.createText('n.tex', '');
    expect(h.index.files()).not.toBe(first[1]);
  });

  it('a renamed file is listed under its new path at once, without a rescan; a folder too', () => {
    const h = harness({ 'ch/one.tex': '\\label{one}', 'ch/two.tex': '\\label{two}', 'main.tex': '\\label{main}' });
    h.runTasks();
    const heard = h.heard();
    h.doc.rename('ch/one.tex', 'z/first.tex');
    expect(keysOf(h.index)).toEqual(['ch/two.tex:1:two', 'main.tex:1:main', 'z/first.tex:1:one']);
    expect(h.heard()).toBe(heard + 1);
    h.doc.rename('ch', 'chapters');
    expect(keysOf(h.index)).toEqual(['chapters/two.tex:1:two', 'main.tex:1:main', 'z/first.tex:1:one']);
    expect(h.index.files().map((f) => f.path)).toEqual(['chapters/two.tex', 'main.tex', 'z/first.tex']);
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS * 4);
    expect(h.counts()).toEqual({ 'z/first.tex': 1, 'chapters/two.tex': 1, 'main.tex': 1 });
  });

  it("a removed file's labels go at once; a text file replaced by a binary one loses its labels and is never scanned again", () => {
    const h = harness({ 'a.tex': '\\label{a}', 'b.tex': '\\label{b}', 'c.tex': '\\label{c}' });
    h.runTasks();
    h.doc.remove('a.tex');
    expect(keysOf(h.index)).toEqual(['b.tex:1:b', 'c.tex:1:c']);
    h.doc.setBinary('b.tex', 'hash', 3);
    expect(keysOf(h.index)).toEqual(['c.tex:1:c']);
    expect(h.index.files()).toEqual([{ path: 'b.tex', kind: 'binary' }, { path: 'c.tex', kind: 'text' }]);
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS * 2);
    expect(h.counts()).toEqual({ 'c.tex': 1 });
  });

  it('a file renamed to .bib loses its labels; a .bib renamed to .tex is scanned after the pause', () => {
    const h = harness({ 'a.tex': '\\label{a}', 'x.bib': '\\label{from-bib}' });
    h.runTasks();
    h.doc.rename('a.tex', 'a.bib');
    expect(h.index.labels()).toEqual([]);
    h.doc.rename('x.bib', 'x.tex');
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS);
    expect(keysOf(h.index)).toEqual(['x.tex:1:from-bib']);
  });

  it('a new file is scanned after the pause', () => {
    const h = harness({ 'a.tex': '' });
    h.runTasks();
    h.doc.createText('new.tex', '\\label{n}');
    expect(h.index.files().map((f) => f.path)).toEqual(['a.tex', 'new.tex']);
    expect(h.index.labels()).toEqual([]);
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS);
    expect(keysOf(h.index)).toEqual(['new.tex:1:n']);
  });

  it('a .bib change reaches onChange after a pause, with the entries read first (off the caller of citations())', () => {
    const h = harness({ 'a.tex': '' });
    h.runTasks();
    const reads = h.refs.reads;
    const heard = h.heard();
    for (let i = 0; i < 5; i++) {
      h.refs.change([]);
      vi.advanceTimersByTime(100);
    }
    expect(h.heard()).toBe(heard);
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS);
    expect(h.heard()).toBe(heard + 1);
    expect(h.refs.reads).toBe(reads + 1);
  });

  it('close(): nothing left: no labels, no files, no timer, no listener, and a pending slice does nothing', () => {
    const h = harness({ 'a.tex': '\\label{a}', 'b.tex': '\\label{b}' });
    h.tasks.shift()?.();
    h.doc.setText('a.tex', '\\label{c}');
    h.refs.change([]);
    h.index.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(h.refs.listening()).toBe(0);
    h.runTasks();
    h.doc.setText('b.tex', 'more');
    vi.advanceTimersByTime(INDEX_DEBOUNCE_MS * 2);
    expect(h.index.labels()).toEqual([]);
    expect(h.index.files()).toEqual([]);
    expect(h.index.citations()).toEqual([]);
    expect(h.index.duplicateLabels()).toEqual([]);
    expect(h.heard()).toBe(0);
    expect(h.index.onChange(() => {})).toBeTypeOf('function');
  });

  it('keys and contexts are kept as the scanner gives them: plain text, never markup', () => {
    const h = harness({ 'a.tex': '<b>bold</b> \\label{<img src=x onerror=alert(1)>}' });
    h.runTasks();
    expect(h.index.labels()[0]).toMatchObject({ key: '<img src=x onerror=alert(1)>', context: '<b>bold</b>' });
    expect(h.index.labels()[0]).toEqual({ ...scanLatex(h.doc.readText('a.tex')).labels[0], path: 'a.tex' });
  });
});

// --- through the session ---

interface Device {
  ports: Ports;
  app: ReturnType<typeof createApp>;
}

function device(remote: MemoryRemoteStore, email: string): Device {
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler: new FakeCompiler({ delayMs: 10 }),
    store: new MemoryProjectStore(),
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
    crypto: new FakeCrypto(),
    auth: new FakeAuth({ signedIn: true, account: { email, name: email } }),
    remote,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource({ service: new FakeReferenceService() }),
    newId: () => `p${++n}`,
    now: () => Date.now(),
  };
  return { ports, app: createApp(ports) };
}

const counts = (s: ProjectSession) => Object.fromEntries((s.index as SessionIndex).scanCounts());

/** A project of `files` chapters with 10 labels each, saved, then opened again. */
async function bigProject(d: Device, files: number): Promise<string> {
  const id = await d.app.createProject('Thesis');
  const s = await d.app.openProject(id);
  s.setAutoCompile(false);
  for (let f = 0; f < files; f++) {
    const body = Array.from({ length: 10 }, (_, i) => `\\section{Part ${i} of ${f}}\\label{s:${f}:${i}}\n${'Words of a paragraph. '.repeat(40)}`).join('\n');
    s.document.createText(`chapters/c${String(f).padStart(3, '0')}.tex`, body);
  }
  await s.close();
  return id;
}

describe('ProjectSession.index', () => {
  it('a project with 200 files opens before its index is built; then 2,000 labels, one onChange, one scan per file', async () => {
    const d = device(new MemoryRemoteStore(), 'ada@example.test');
    const id = await bigProject(d, 200);
    const s = await d.app.openProject(id);
    s.setAutoCompile(false);
    expect(s.index.ready()).toBe(false);
    expect(Object.keys(counts(s))).toHaveLength(0);
    expect(s.index.files()).toHaveLength(201);
    let heard = 0;
    s.index.onChange(() => heard++);
    await tick(100);
    expect(s.index.ready()).toBe(true);
    expect(s.index.labels()).toHaveLength(2000);
    expect(heard).toBe(1);
    expect(Object.values(counts(s)).every((n) => n === 1)).toBe(true);
    // One edit: that file, once, after the pause.
    const doc = s.document as MemoryProjectDocument;
    for (let i = 0; i < 10; i++) {
      doc.editText('chapters/c007.tex', 0, 0, i === 9 ? '\\label{typed}' : 'x');
      await tick(100);
    }
    await tick(INDEX_DEBOUNCE_MS);
    expect(counts(s)['chapters/c007.tex']).toBe(2);
    expect(Object.entries(counts(s)).filter(([, n]) => n !== 1).map(([p]) => p)).toEqual(['chapters/c007.tex']);
    expect(s.index.labels().some((l) => l.key === 'typed' && l.path === 'chapters/c007.tex')).toBe(true);
    await s.close();
    expect(s.index.labels()).toEqual([]);
  });

  it('citations() are the session references, and a .bib edit reaches index.onChange', async () => {
    const d = device(new MemoryRemoteStore(), 'ada@example.test');
    const s = await d.app.openProject(await d.app.createProject('Paper'));
    s.setAutoCompile(false);
    await tick(100);
    let heard = 0;
    s.index.onChange(() => heard++);
    s.document.createText('refs.bib', '@book{knuth, title={TeX}, year=1984}');
    // At once for the new file (files() changed), then after the pause for its entries.
    expect(heard).toBe(1);
    await tick(INDEX_DEBOUNCE_MS);
    expect(heard).toBe(2);
    expect(s.index.citations()).toBe(s.references.entries());
    expect(s.index.citations().map((e) => e.key)).toEqual(['knuth']);
    expect(counts(s)['refs.bib']).toBeUndefined();
    await s.close();
  });

  it('a label added on another device reaches this one through a Drive merge: that file scanned once, after the pause', async () => {
    const remote = new MemoryRemoteStore();
    const a = device(remote, 'ada@example.test');
    const sa = await a.app.openProject(await bigProject(a, 5));
    sa.setAutoCompile(false);
    await sa.linkToRemote();
    await tick(100);
    const b = device(remote, 'bob@example.test');
    const sb = await b.app.openProject(await b.app.openRemoteProject(remote.files()[0]?.meta.remoteId ?? ''));
    sb.setAutoCompile(false);
    await tick(100);
    const before = counts(sa);
    sb.document.createText('chapters/c002.tex', `${sb.document.readText('chapters/c002.tex')}\n\\label{from-bob}`);
    await sb.syncNow();
    let heard = 0;
    sa.index.onChange(() => heard++);
    await sa.syncNow();
    expect(sa.document.readText('chapters/c002.tex')).toContain('from-bob');
    await tick(INDEX_DEBOUNCE_MS);
    expect(sa.index.labels().find((l) => l.key === 'from-bob')).toMatchObject({ path: 'chapters/c002.tex', line: 21 });
    expect(heard).toBe(1);
    expect(counts(sa)).toEqual({ ...before, 'chapters/c002.tex': (before['chapters/c002.tex'] ?? 0) + 1 });
    await sa.close();
    await sb.close();
  });
});
