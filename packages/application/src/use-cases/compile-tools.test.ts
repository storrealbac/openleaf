// The session's compile tools (M4d): locate, the word count and the compile choices.
import { countWords } from '@core/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompileState, Ports, ProjectSession } from '../index';
import type { ProjectStorePort, StoredProject } from '../shared/ports/project-store';
import type { ToolResult, ToolRun } from '../features/compile/compiler-port';
import {
  FakeArchive,
  FakeAuth,
  FakeCompiler,
  FakeCrypto,
  FakeSharing,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  MemoryRelayHub,
  MemoryRemoteStore,
  gzipStored,
  type MemoryProjectDocument,
  FakeReferenceSource,
} from '../testing/index';
import { createApp } from './create-app';
import { LOCATE_SLICE_LINES, projectPaths } from '../features/locate/locate';
import { inMemoryPorts } from '../testing/in-memory-ports';

const utf8 = (s: string) => new TextEncoder().encode(s);
const SP_PER_BP = 65781.76;
const ENGINES = new Set(['pdflatex', 'xelatex', 'lualatex']);
type Done = Extract<CompileState, { status: 'done' }>;

/** A classic one-object-per-page PDF whose pages are `height` points tall. */
function pdfOfPages(height: number, pages = 1): Uint8Array {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 ${height}] >>`),
  ];
  let body = '%PDF-1.4\n';
  objects.forEach((o, i) => {
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  body += `trailer\n<< /Root 1 0 R >>\n%%EOF\n`;
  return utf8(body);
}

const ROOT = '/home/web_user/project_dir';
/**
 * One page: line 3 of main.tex and line 2 of chapters/one.tex share the first
 * line box (72 pt from the left, baseline 136.8 pt from the top); a box from
 * the class file sits at 304 pt from the top.
 */
function synctexOf(prefix = `${ROOT}/./`, main = 'main.tex'): string {
  return [
    'SyncTeX Version:1',
    `Input:1:${prefix}${main}`,
    'Input:2:/tmp/texlive_remote/26/article.cls',
    `Input:3:${prefix}chapters//one.tex`,
    'Output:pdf', 'Magnification:1000', 'Unit:1', 'X Offset:0', 'Y Offset:0', 'Content:', '!100', '{1',
    '[1,1:0,0:26313000,32890000,0',
    '(1,4:4736286,9000000:20000000,455111,127431', 'g1,3:8000000,9000000', 'g3,2:12000000,9000000', ')',
    '(2,7:4736286,20000000:20000000,455111,127431', 'g2,7:8000000,20000000', ')',
    ']', '}1', '!20', 'Postamble:', 'Count:5', '!20', 'Post scriptum:', '',
  ].join('\n');
}

/** v (sp from the top) as y in PDF points from the bottom of a page `height` tall. */
const yOf = (v: number, height = 500): number => height - v / SP_PER_BP;

interface Harness {
  ports: Ports;
  compiler: FakeCompiler;
  archive: FakeArchive;
  store: MemoryProjectStore;
  session: ProjectSession;
  editor: MemoryProjectDocument;
  done: () => Done[];
}

async function open(options: { store?: ProjectStorePort; delayMs?: number } = {}): Promise<Harness> {
  const compiler = new FakeCompiler({ delayMs: options.delayMs ?? 50 });
  const store = new MemoryProjectStore();
  const archive = new FakeArchive();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store: options.store ?? store,
    documents: new MemoryProjectDocumentPort(),
    archive,
    crypto: new FakeCrypto(),
    auth: new FakeAuth(),
    remote: new MemoryRemoteStore(),
    newId: () => `p${++n}`,
    transport: new MemoryRelayHub({ relays: 0 }).transport(),
    sharing: new FakeSharing(),
    references: new FakeReferenceSource(),
    now: () => Date.now(),
  };
  const app = createApp(ports);
  const session = await app.openProject(await app.createProject('Test'));
  session.setAutoCompile(false);
  const editor = session.document as MemoryProjectDocument;
  const states: CompileState[] = [];
  session.onCompileState((s) => states.push(s));
  return { ports, compiler, archive, store, session, editor, done: () => states.filter((s): s is Done => s.status === 'done') };
}

/** Engine runs write this SyncTeX data (gzipped) and a PDF of pages this tall. */
function writeSynctex(h: Harness, synctex: () => string | null, height = 500): void {
  h.compiler.setHandler((req: ToolRun): ToolResult => {
    const r = h.compiler.simulate(req);
    if (!ENGINES.has(req.tool)) return r;
    const base = req.mainFile.replace(/\.tex$/, '');
    const outputs = new Map(r.outputs);
    outputs.set(`${base}.pdf`, pdfOfPages(height));
    const data = synctex();
    if (data !== null) outputs.set(`${base}.synctex.gz`, gzipStored(utf8(data)));
    return { ...r, outputs };
  });
}

async function compileAndWait(h: Harness): Promise<Done> {
  const before = h.done().length;
  h.session.compileNow();
  await vi.advanceTimersByTimeAsync(2000);
  expect(h.done().length).toBe(before + 1);
  return h.done().at(-1) as Done;
}

const engineRuns = (c: FakeCompiler) => c.runs.filter((r) => ENGINES.has(r.tool));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('locate', () => {
  async function withChapter(options: { delayMs?: number } = {}): Promise<Harness> {
    const h = await open(options);
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\nHello\n\\input{chapters/one}\n\\end{document}\n');
    h.session.document.createText('chapters/one.tex', 'First.\nSecond.\n', 'utf-8');
    return h;
  }

  it('shows a compile\'s result before reading its SyncTeX data, then becomes available', async () => {
    const h = await withChapter();
    writeSynctex(h, () => synctexOf());
    const seen: { available: boolean; gunzips: number }[] = [];
    h.session.onCompileState((s) => {
      if (s.status === 'done') seen.push({ available: h.session.locate.available(), gunzips: h.archive.gunzipCalls });
    });
    const changes = vi.fn();
    h.session.locate.onChange(changes);
    await compileAndWait(h);
    expect(seen).toEqual([{ available: false, gunzips: 0 }]);
    expect(h.session.locate.available()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('maps engine paths to project files, both ways, with the page height of the PDF', async () => {
    const h = await withChapter();
    writeSynctex(h, () => synctexOf());
    await compileAndWait(h);
    const locate = h.session.locate;
    const box = locate.toPdf('main.tex', 3);
    expect(box?.page).toBe(1);
    expect(box?.x).toBeCloseTo(4736286 / SP_PER_BP, 3);
    expect(box?.y).toBeCloseTo(yOf(9000000 + 127431), 3);
    expect(box?.height).toBeCloseTo((455111 + 127431) / SP_PER_BP, 3);
    expect(locate.toPdf('chapters/one.tex', 2)).toEqual(box);
    expect(locate.toSource(1, 100, yOf(9000000) + 1)).toEqual({ path: 'main.tex', line: 3, column: null });
    expect(locate.toSource(1, 150, yOf(9000000) + 1)).toEqual({ path: 'chapters/one.tex', line: 2, column: null });
  });

  it('answers null for a place in a file outside the project, a line with nothing, a file it does not know', async () => {
    const h = await withChapter();
    writeSynctex(h, () => synctexOf());
    await compileAndWait(h);
    const locate = h.session.locate;
    expect(locate.toSource(1, 150, yOf(20000000) + 1)).toBeNull(); // article.cls
    expect(locate.toPdf('main.tex', 40)).toBeNull();
    expect(locate.toPdf('nowhere.tex', 1)).toBeNull();
    expect(locate.toSource(1, 5, 5)).toBeNull();
  });

  it('a file renamed since the compile is not answered with its old name', async () => {
    const h = await withChapter();
    writeSynctex(h, () => synctexOf());
    await compileAndWait(h);
    h.session.document.rename('chapters/one.tex', 'chapters/first.tex');
    expect(h.session.locate.toSource(1, 150, yOf(9000000) + 1)).toBeNull();
  });

  it('maps paths of a main file in a folder, the engine working there', () => {
    const files = [
      `${ROOT}/thesis/./main.tex`,
      `${ROOT}/thesis/./chapters//one.tex`,
      `${ROOT}/thesis/../shared/macros.tex`,
      './relative.tex',
      '/tmp/texlive_remote/26/book.cls',
    ];
    expect(projectPaths(files, 'thesis/main.tex')).toEqual(
      new Map([
        [files[0], 'thesis/main.tex'],
        [files[1], 'thesis/chapters/one.tex'],
        [files[2], 'shared/macros.tex'],
        [files[3], 'thesis/relative.tex'],
        [files[4], null],
      ]),
    );
    // Names relative to the working directory, as other builds write them.
    expect(projectPaths(['./main.tex', 'chapters/one.tex', '../up.tex'], 'main.tex')).toEqual(
      new Map([['./main.tex', 'main.tex'], ['chapters/one.tex', 'chapters/one.tex'], ['../up.tex', 'up.tex']]),
    );
  });

  it('is unavailable after a compile that left no SyncTeX data, and tells its listeners', async () => {
    const h = await withChapter();
    let data: string | null = synctexOf();
    writeSynctex(h, () => data);
    await compileAndWait(h);
    expect(h.session.locate.available()).toBe(true);
    const changes = vi.fn();
    h.session.locate.onChange(changes);
    data = null;
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\nOther\n\\end{document}\n');
    await compileAndWait(h);
    expect(h.session.locate.available()).toBe(false);
    expect(h.session.locate.toPdf('main.tex', 3)).toBeNull();
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('by default reads the data of a compile that went on past its errors, as its PDF is shown', async () => {
    const h = await withChapter();
    writeSynctex(h, () => synctexOf());
    await compileAndWait(h);
    const gunzips = h.archive.gunzipCalls;
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\n\\undefinedthing\n\\end{document}\n');
    const failed = await compileAndWait(h);
    expect(failed.outcome).toBe('latex-error');
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.archive.gunzipCalls).toBeGreaterThan(gunzips);
    expect(h.session.locate.available()).toBe(true);
  });

  it('with stop on the first error keeps the data of the last good compile when a compile fails, without reading it again', async () => {
    const h = await withChapter();
    h.session.setCompileChoices({ stopOnFirstError: true });
    await vi.advanceTimersByTimeAsync(5000);
    writeSynctex(h, () => synctexOf());
    await compileAndWait(h);
    const gunzips = h.archive.gunzipCalls;
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\n\\undefinedthing\n\\end{document}\n');
    const failed = await compileAndWait(h);
    expect(failed.outcome).toBe('latex-error');
    expect(h.session.locate.available()).toBe(true);
    expect(h.archive.gunzipCalls).toBe(gunzips);
  });

  it('is unavailable when the data cannot be read: not gzip, not SyncTeX, or a PDF without page sizes', async () => {
    for (const bad of ['garbage', 'not-synctex', 'no-heights'] as const) {
      const h = await withChapter();
      h.compiler.setHandler((req) => {
        const r = h.compiler.simulate(req);
        if (!ENGINES.has(req.tool)) return r;
        const outputs = new Map(r.outputs);
        outputs.set('main.pdf', bad === 'no-heights' ? utf8('%PDF-1.4\nno pages\n') : pdfOfPages(500));
        outputs.set('main.synctex.gz', bad === 'garbage' ? utf8('not gzip') : gzipStored(utf8(bad === 'not-synctex' ? 'hello' : synctexOf())));
        return { ...r, outputs };
      });
      await compileAndWait(h);
      expect(h.session.locate.available(), bad).toBe(false);
      await h.session.close();
    }
  });

  it('a newer compile stops the reading of an older one', async () => {
    // No engine delay: a compile runs in microtasks, the reading in timer tasks, so they interleave as told.
    const h = await withChapter({ delayMs: 0 });
    const filler = Array.from({ length: 3 * LOCATE_SLICE_LINES }, () => '!1').join('\n');
    let which = 1;
    writeSynctex(h, () => (which === 1 ? synctexOf().replace('Content:\n', `Content:\n${filler}\n`) : synctexOf().replace('g1,3:', 'g1,30:')));
    const changes = vi.fn();
    h.session.locate.onChange(changes);
    const microtasks = async () => {
      for (let i = 0; i < 100; i++) await Promise.resolve();
    };
    h.session.compileNow();
    await microtasks();
    expect(h.done()).toHaveLength(1);
    // Compile 1's reading: ungzip, page heights, its first slice of parsing.
    for (let i = 0; i < 3; i++) await vi.advanceTimersToNextTimerAsync();
    expect(h.archive.gunzipCalls).toBe(1);
    expect(h.session.locate.available()).toBe(false);
    which = 2;
    h.session.compileNow();
    await microtasks();
    expect(h.done()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    // Only compile 2's data was read to its end: line 30 is where its record is.
    expect(h.archive.gunzipCalls).toBe(2);
    expect(h.session.locate.toPdf('main.tex', 30)).not.toBeNull();
    expect(h.session.locate.toPdf('main.tex', 3)).toBeNull();
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('reads a large file in slices, yielding between them', async () => {
    const h = await withChapter();
    const filler = Array.from({ length: 5 * LOCATE_SLICE_LINES }, () => '!1').join('\n');
    writeSynctex(h, () => synctexOf().replace('Content:\n', `Content:\n${filler}\n`));
    h.session.compileNow();
    for (let i = 0; i < 200 && h.done().length < 1; i++) await vi.advanceTimersToNextTimerAsync();
    let tasks = 0;
    while (!h.session.locate.available() && tasks < 50) {
      await vi.advanceTimersToNextTimerAsync();
      tasks++;
    }
    // At least one turn per slice of parsing: the filler alone is five slices.
    expect(tasks).toBeGreaterThanOrEqual(5);
    expect(h.session.locate.available()).toBe(true);
  });

  it('stops reading when the session closes', async () => {
    const h = await withChapter();
    writeSynctex(h, () => synctexOf());
    const changes = vi.fn();
    h.session.locate.onChange(changes);
    h.session.onCompileState((s) => {
      if (s.status === 'done') void h.session.close();
    });
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(2000);
    expect(changes).not.toHaveBeenCalled();
    expect(h.archive.gunzipCalls).toBe(0);
  });

  it('never answers a jump with the data of a PDF that is no longer shown, while a compile shows its first pass', async () => {
    const h = await withChapter();
    // Engine runs 1 and 2 (the first compile) write data with line 3 at the first line box; runs 3
    // and 4 (the second compile) moved it to line 30. Run 3 changes the aux file, so the planner
    // asks for run 4 and the pane shows run 3's PDF while run 4 is held open.
    let n = 0;
    let release: () => void = () => {};
    h.compiler.setHandler((req: ToolRun): ToolResult | Promise<ToolResult> => {
      const r = h.compiler.simulate(req);
      if (!ENGINES.has(req.tool)) return r;
      n++;
      const outputs = new Map(r.outputs);
      outputs.set('main.pdf', pdfOfPages(500));
      outputs.set('main.synctex.gz', gzipStored(utf8(n <= 2 ? synctexOf() : synctexOf().replace('g1,3:', 'g1,30:'))));
      if (n === 3) outputs.set('main.aux', utf8('\\relax\n\\gdef \\@abspage@last{2}\n'));
      const out = { ...r, outputs };
      if (n === 4) return new Promise<ToolResult>((resolve) => (release = () => resolve(out)));
      return out;
    });
    const first = await compileAndWait(h);
    expect(h.session.locate.toPdf('main.tex', 3)).not.toBeNull();

    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(2000);
    expect(n).toBe(4);
    const state = h.session.getCompileState();
    expect(state).toMatchObject({ status: 'compiling', pass: 2 });
    expect(state.status === 'compiling' && state.pdf !== first.pdf).toBe(true);
    // The PDF on screen is run 3's: line 3 is no longer at that box, so no answer from run 2's data.
    expect(h.session.locate.toPdf('main.tex', 3)).toBeNull();
    expect(h.session.locate.toSource(1, 100, yOf(9000000) + 1)?.line ?? 30).toBe(30);

    release();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
    expect(h.session.locate.toPdf('main.tex', 30)).not.toBeNull();
    expect(h.session.locate.toPdf('main.tex', 3)).toBeNull();
  });

  it('a compile stopped after it showed a pass: a jump uses that pass\'s data, as its PDF is shown', async () => {
    const h = await withChapter();
    // As above: run 3 moved line 3 to line 30 and is shown; run 4 never ends.
    let n = 0;
    h.compiler.setHandler((req: ToolRun): ToolResult | Promise<ToolResult> => {
      const r = h.compiler.simulate(req);
      if (!ENGINES.has(req.tool)) return r;
      n++;
      if (n === 4) return new Promise<ToolResult>(() => {});
      const outputs = new Map(r.outputs);
      outputs.set('main.pdf', pdfOfPages(500));
      outputs.set('main.synctex.gz', gzipStored(utf8(n <= 2 ? synctexOf() : synctexOf().replace('g1,3:', 'g1,30:'))));
      if (n === 3) outputs.set('main.aux', utf8('\\relax\n\\gdef \\@abspage@last{2}\n'));
      return { ...r, outputs };
    });
    await compileAndWait(h);
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'compiling', pass: 2 });

    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'stopped', pdfFresh: true });
    expect(h.session.locate.toPdf('main.tex', 30)).not.toBeNull();
    expect(h.session.locate.toPdf('main.tex', 3)).toBeNull();
  });
});

describe('word count', () => {
  it('counts from the main file through its \\input files, as countWords does', async () => {
    const h = await open();
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nSome words here $x$.\n\\input{chapters/one}\n\\input{missing}\n\\end{document}\n');
    h.session.document.createText('chapters/one.tex', 'Two more.\n', 'utf-8');
    const count = h.session.wordCount();
    expect(count).toMatchObject({ words: 5, headers: 1, inlineMath: 1, missing: ['missing.tex'] });
    expect(new Map(count.perFile)).toEqual(new Map([['main.tex', 3], ['chapters/one.tex', 2]]));
    const files = new Map([...h.session.document.listFiles()].filter(([, e]) => e.kind === 'text').map(([p]) => [p, h.session.document.readText(p)]));
    expect(count).toEqual(countWords(files, 'main.tex'));
  });

  it('finds the main file as a compile does when the setting names none', async () => {
    const h = await open();
    h.session.document.setSettings({ mainFile: 'gone.tex' });
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\nOne two\n\\end{document}\n');
    expect(h.session.wordCount().words).toBe(2);
  });

  it('answers zeros for a project with no main file', async () => {
    const h = await open();
    h.editor.setText('main.tex', 'no document here');
    expect(h.session.wordCount()).toMatchObject({ words: 0, headers: 0, captions: 0, inlineMath: 0, displayMath: 0, missing: [] });
  });
});

describe('compile choices', () => {
  it('start false and reach every engine run, and no helper run', async () => {
    const h = await open();
    expect(h.session.getCompileChoices()).toEqual({ stopOnFirstError: false, draft: false });
    h.editor.setText('main.tex', '\\documentclass{article}\\begin{document}\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}');
    h.session.document.createText('refs.bib', '@book{k, title={T}}', 'utf-8');
    await compileAndWait(h);
    expect(h.compiler.runs.some((r) => r.tool === 'bibtex')).toBe(true);
    for (const r of h.compiler.runs) expect(r.options).toEqual(ENGINES.has(r.tool) ? { haltOnError: false, draft: false } : undefined);
  });

  it('a change is saved on this device at once and compiles again, once', async () => {
    const h = await open();
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n');
    await compileAndWait(h);
    const runs = h.compiler.runs.length;
    const compiles = h.done().length;
    h.session.setCompileChoices({ stopOnFirstError: true });
    expect(h.session.getCompileChoices()).toEqual({ stopOnFirstError: true, draft: false });
    await vi.advanceTimersByTimeAsync(0);
    expect((await h.store.load(h.session.id))?.compile).toEqual({ stopOnFirstError: true, draft: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.done().length).toBe(compiles + 1);
    const after = h.compiler.runs.slice(runs);
    expect(after.length).toBeGreaterThan(0);
    for (const r of after) expect(r.options).toEqual({ haltOnError: true, draft: false });
    h.session.setCompileChoices({ draft: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.done().length).toBe(compiles + 2);
    expect(h.compiler.runs.at(-1)?.options).toEqual({ haltOnError: true, draft: true });
  });

  it('a patch that changes nothing saves nothing and compiles nothing', async () => {
    const h = await open();
    await vi.advanceTimersByTimeAsync(5000);
    const saves = h.store.saves;
    h.session.setCompileChoices({ draft: false });
    h.session.setCompileChoices({});
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.store.saves).toBe(saves);
    expect(h.compiler.runs).toHaveLength(0);
  });

  it('a change while a compile runs gives one more compile, with the new choices', async () => {
    const h = await open({ delayMs: 500 });
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n');
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(100);
    h.session.setCompileChoices({ draft: true });
    h.session.setCompileChoices({ stopOnFirstError: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.done()).toHaveLength(2);
    expect(h.compiler.runs.at(-1)?.options).toEqual({ haltOnError: true, draft: true });
  });

  it('are not part of the shared document: no document change, nothing to upload', async () => {
    const h = await open();
    const before = h.session.document.encode();
    const changes = vi.fn();
    h.session.document.onChange(changes);
    h.session.setCompileChoices({ stopOnFirstError: true, draft: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(changes).not.toHaveBeenCalled();
    expect(h.session.document.encode()).toEqual(before);
    expect(h.session.getSyncState()).toEqual({ status: 'local-only' });
  });

  it('survive closing and opening the project again', async () => {
    const h = await open();
    h.session.setCompileChoices({ draft: true });
    await h.session.close();
    const again = await createApp(h.ports).openProject(h.session.id);
    expect(again.getCompileChoices()).toEqual({ stopOnFirstError: false, draft: true });
    await again.close();
  });

  it('a project stored before the choices existed opens with both false', async () => {
    const inner = new MemoryProjectStore();
    // A store that returns records as an adapter written before M4d would: no compile field.
    const old: ProjectStorePort = {
      list: () => inner.list(),
      save: (p) => inner.save(p),
      remove: (id) => inner.remove(id),
      readMark: (id) => inner.readMark(id),
      setReadMark: (id, mark) => inner.setReadMark(id, mark),
      load: async (id) => {
        const p = await inner.load(id);
        if (!p) return null;
        const { compile: _, ...rest } = p;
        return rest as StoredProject;
      },
    };
    const h = await open({ store: old });
    expect(h.session.getCompileChoices()).toEqual({ stopOnFirstError: false, draft: false });
    h.editor.setText('main.tex', '\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n');
    await compileAndWait(h);
    expect(engineRuns(h.compiler)[0]?.options).toEqual({ haltOnError: false, draft: false });
  });
});
