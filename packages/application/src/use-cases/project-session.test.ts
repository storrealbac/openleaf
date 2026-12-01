import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompileState, Ports, ProjectSession, SaveState } from '../index';
import {
  FakeArchive,
  FakeCompiler,
  FakeCrypto,
  MemoryProjectDocumentPort,
  MemoryProjectStore,
  type MemoryProjectDocument,
  FakeAuth,
  FakeSharing,
  MemoryRelayHub,
  MemoryRemoteStore,
  FakeReferenceSource,
} from '../testing/index';
import { CompilerNetworkError } from '../features/compile/compiler-port';
import { createApp } from './create-app';
import { AUTO_VERSION_MS, AUTOSAVE_DEBOUNCE_MS, COMPILE_DEBOUNCE_MS, readUnencodable, unencodableMessage } from './project-session';
import { inMemoryPorts } from '../testing/in-memory-ports';

const text = (b: Uint8Array | null | undefined) => (b ? new TextDecoder().decode(b) : '');
const doc = (title: string, body = '') =>
  `\\documentclass{article}\n\\begin{document}\n\\section{${title}}\n${body}\n\\end{document}\n`;
type Done = Extract<CompileState, { status: 'done' }>;
/** What the store's save gives back. */
type Saved = Awaited<ReturnType<MemoryProjectStore['save']>>;

interface Harness {
  ports: Ports;
  compiler: FakeCompiler;
  store: MemoryProjectStore;
  session: ProjectSession;
  editor: MemoryProjectDocument;
  states: CompileState[];
  done: () => Done[];
}

async function open(options: { delayMs?: number; main?: string } = {}): Promise<Harness> {
  const compiler = new FakeCompiler({ delayMs: options.delayMs ?? 100 });
  const store = new MemoryProjectStore();
  let n = 0;
  const ports: Ports = {
    ...inMemoryPorts(),
    compiler,
    store,
    documents: new MemoryProjectDocumentPort(),
    archive: new FakeArchive(),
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
  const id = await app.createProject('Test');
  const session = await app.openProject(id);
  // The memory adapter's documents have a setText helper that stands in for an editor.
  const editor = session.document as MemoryProjectDocument;
  if (options.main !== undefined) {
    session.setAutoCompile(false);
    editor.setText('main.tex', options.main);
    session.setAutoCompile(true);
  }
  const states: CompileState[] = [];
  session.onCompileState((s) => states.push(s));
  return {
    ports,
    compiler,
    store,
    session,
    editor,
    states,
    done: () => states.filter((s): s is Done => s.status === 'done'),
  };
}

/** Starts a compile now and runs fake time until it has finished. */
async function compileAndWait(h: Harness, ms = 5000): Promise<Done> {
  const before = h.done().length;
  h.session.compileNow();
  await vi.advanceTimersByTimeAsync(ms);
  const done = h.done();
  expect(done.length).toBe(before + 1);
  return done.at(-1) as Done;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('ProjectSession compile scheduling', () => {
  it('starts idle and does not compile on open', async () => {
    const h = await open();
    expect(h.session.getCompileState()).toEqual({ status: 'idle' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.compiler.runs).toHaveLength(0);
  });

  it('compiles once, 500 ms after a document change', async () => {
    const h = await open();
    h.editor.setText('main.tex', doc('One'));
    await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS - 1);
    expect(h.compiler.runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.compiler.runs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.done()).toHaveLength(1);
    expect(h.done()[0]).toMatchObject({ outcome: 'ok', passes: 2 });
    expect(text(h.done()[0]?.pdf)).toContain('(One) Tj');
  });

  it('restarts the debounce on every change', async () => {
    const h = await open();
    for (let i = 0; i < 5; i++) {
      h.editor.setText('main.tex', doc(`V${i}`));
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(h.compiler.runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.done()).toHaveLength(1);
    expect(text(h.done()[0]?.pdf)).toContain('(V4) Tj');
  });

  it('runs exactly one more compile for changes made during a compile, ending on the final text', async () => {
    const h = await open({ delayMs: 1000 });
    h.editor.setText('main.tex', doc('First'));
    await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS + 10);
    expect(h.compiler.inFlight).toBe(1);
    // Three edits while the first compile (two passes, 2 s) runs; each debounce fires mid-compile.
    for (const title of ['Second', 'Third', 'Final']) {
      h.editor.setText('main.tex', doc(title));
      await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS + 10);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    const done = h.done();
    expect(done).toHaveLength(2);
    expect(text(done[1]?.pdf)).toContain('(Final) Tj');
    expect(text(h.compiler.runs.at(-1)?.files.get('main.tex'))).toContain('Final');

    // The PDF only ever moves forward: once a newer one is shown, an older one never returns.
    const order = ['First', 'Second', 'Third', 'Final'];
    const shown = h.states
      .map((s) => ('pdf' in s ? text(s.pdf) : ''))
      .map((pdf) => order.findIndex((t) => pdf.includes(`(${t}) Tj`)))
      .filter((i) => i >= 0);
    expect(shown).toEqual([...shown].sort((a, b) => a - b));
    expect(h.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
  });

  it('never runs two compiles at once', async () => {
    const h = await open({ delayMs: 700 });
    let maxInFlight = 0;
    h.compiler.setHandler((req) => {
      maxInFlight = Math.max(maxInFlight, h.compiler.inFlight);
      return h.compiler.simulate(req);
    });
    for (let i = 0; i < 10; i++) {
      h.editor.setText('main.tex', doc(`T${i}`));
      if (i % 3 === 0) h.session.compileNow();
      await vi.advanceTimersByTimeAsync(400);
    }
    await vi.advanceTimersByTimeAsync(20_000);
    expect(maxInFlight).toBe(1);
    expect(text(h.done().at(-1)?.pdf)).toContain('(T9) Tj');
  });

  it('shows the PDF of pass 1 while pass 2 runs', async () => {
    const h = await open({ delayMs: 1000 });
    h.editor.setText('main.tex', doc('Passes'));
    await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS);
    expect(h.session.getCompileState()).toEqual({ status: 'compiling', pass: 1, pdf: null });
    await vi.advanceTimersByTimeAsync(1000);
    const state = h.session.getCompileState();
    expect(state).toMatchObject({ status: 'compiling', pass: 2 });
    expect(text(state.status === 'compiling' ? state.pdf : null)).toContain('(Passes) Tj');
    expect(h.compiler.inFlight).toBe(1);
  });

  it('loads the engine before the first compile only', async () => {
    const h = await open();
    await compileAndWait(h);
    expect(h.states[0]).toEqual({ status: 'loading-engine', loadedBytes: 0, totalBytes: null, pdf: null });
    expect(h.states).toContainEqual({ status: 'loading-engine', loadedBytes: 1000, totalBytes: 1000, pdf: null });
    h.states.length = 0;
    await compileAndWait(h);
    expect(h.states.some((s) => s.status === 'loading-engine')).toBe(false);
    expect(h.compiler.warmUpCalls).toBe(1);
  });

  it('does not compile on changes with auto-compile off, but compileNow still works', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Manual'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.compiler.runs).toHaveLength(0);
    const done = await compileAndWait(h);
    expect(text(done.pdf)).toContain('(Manual) Tj');
  });

  it('turning auto-compile off cancels a pending debounce', async () => {
    const h = await open();
    h.editor.setText('main.tex', doc('X'));
    await vi.advanceTimersByTimeAsync(200);
    h.session.setAutoCompile(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.compiler.runs).toHaveLength(0);
  });
});

describe('ProjectSession stopCompile', () => {
  /** TeX never ends on it: the macro expands to itself. */
  const LOOP = doc('Loop', '\\def\\a{\\a}\\a');

  /** A project with a good PDF, whose next compile is in its loop. */
  async function looping(): Promise<{ h: Harness; good: Done }> {
    const h = await open({ main: doc('Good') });
    const good = await compileAndWait(h);
    h.editor.setText('main.tex', LOOP);
    await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS + 1000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'compiling', pass: 1 });
    expect(h.compiler.inFlight).toBe(1);
    return { h, good };
  }

  it('ends a compile that never ends: the PDF stays, the state says stopped, no compile finished, and the next edit compiles', async () => {
    const { h, good } = await looping();
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.session.getCompileState()).toEqual({ status: 'stopped', pdf: good.pdf, pdfFresh: false });
    expect(h.compiler.inFlight).toBe(0);
    expect(h.done()).toEqual([good]);

    h.editor.setText('main.tex', doc('Fixed'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.done()).toHaveLength(2);
    expect(h.done()[1]).toMatchObject({ outcome: 'ok' });
    expect(text(h.done()[1]?.pdf)).toContain('(Fixed) Tj');
  });

  it('the next compile says the engine is loaded again, with its progress, while the PDF stays', async () => {
    const { h, good } = await looping();
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    // The stopped run took the engine with it; its load is held here.
    let progress: (p: { loadedBytes: number; totalBytes: number | null }) => void = () => {};
    let loaded: () => void = () => {};
    const warmUp = vi.spyOn(h.compiler, 'warmUp').mockImplementation((onProgress) => {
      if (onProgress) progress = onProgress;
      return new Promise((resolve) => (loaded = resolve));
    });
    h.states.length = 0;
    h.editor.setText('main.tex', doc('Fixed'));
    await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS);
    expect(h.session.getCompileState()).toEqual({ status: 'loading-engine', loadedBytes: 0, totalBytes: null, pdf: good.pdf });
    progress({ loadedBytes: 400, totalBytes: 1000 });
    expect(h.session.getCompileState()).toEqual({ status: 'loading-engine', loadedBytes: 400, totalBytes: 1000, pdf: good.pdf });
    expect(h.compiler.inFlight).toBe(0);
    loaded();
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
    expect(h.states.every((s) => 'pdf' in s && s.pdf !== null)).toBe(true);
    warmUp.mockRestore();
    // Loaded once: the compile after that one says nothing of it.
    h.states.length = 0;
    await compileAndWait(h);
    expect(h.states.some((s) => s.status === 'loading-engine')).toBe(false);
  });

  it('when the engine cannot be loaded again, the PDF stays with the network error, and a retry loads it', async () => {
    const { h, good } = await looping();
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Fixed'));
    const warmUp = vi.spyOn(h.compiler, 'warmUp').mockImplementation(() => Promise.reject(new CompilerNetworkError('offline')));
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'network-error', pdf: good.pdf, pdfFresh: false });
    warmUp.mockRestore();
    expect(text((await compileAndWait(h)).pdf)).toContain('(Fixed) Tj');
  });

  it('nothing compiles by itself afterwards, not even edits typed before it, until the next edit', async () => {
    const { h } = await looping();
    // One edit whose debounce ended during the compile (a follow-up was due), one whose debounce is pending.
    h.editor.setText('main.tex', `${LOOP}% one\n`);
    await vi.advanceTimersByTimeAsync(COMPILE_DEBOUNCE_MS + 10);
    h.editor.setText('main.tex', `${LOOP}% two\n`);
    await vi.advanceTimersByTimeAsync(100);
    const runs = h.compiler.runs.length;
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.compiler.runs).toHaveLength(runs);
    expect(h.session.getCompileState().status).toBe('stopped');

    h.editor.setText('main.tex', doc('Next'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
  });

  it('Recompile compiles again, also when pressed right after Stop', async () => {
    const { h } = await looping();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('By hand'));
    h.session.stopCompile();
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'done', outcome: 'ok' });
    expect(text(h.done().at(-1)?.pdf)).toContain('(By hand) Tj');
  });

  it('stopped in a later pass, keeps the pass already shown; an older PDF never returns', async () => {
    const h = await open({ main: doc('Good') });
    await compileAndWait(h);
    // Pass 1 changes the aux file, so the planner asks for pass 2, which never ends.
    let n = 0;
    h.compiler.setHandler((req) => {
      n++;
      if (n > 1) return new Promise(() => {});
      const r = h.compiler.simulate(req);
      return { ...r, outputs: new Map([...r.outputs, ['main.aux', new TextEncoder().encode('\\relax % changed\n')]]) };
    });
    h.editor.setText('main.tex', doc('New'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.session.getCompileState()).toMatchObject({ status: 'compiling', pass: 2 });
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    const state = h.session.getCompileState();
    expect(state).toMatchObject({ status: 'stopped', pdfFresh: true });
    expect(text('pdf' in state ? state.pdf : null)).toContain('(New) Tj');

    h.compiler.setHandler(null);
    h.states.length = 0;
    await compileAndWait(h);
    const shown = h.states.map((s) => ('pdf' in s ? text(s.pdf) : ''));
    expect(shown.every((pdf) => pdf.includes('(New) Tj'))).toBe(true);
  });

  it('while the engine loads, stops waiting for it; the next compile uses the engine once it is there', async () => {
    const h = await open({ main: doc('Slow engine') });
    let loaded: () => void = () => {};
    const warmUp = vi.spyOn(h.compiler, 'warmUp').mockImplementation(() => new Promise((resolve) => (loaded = resolve)));
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.session.getCompileState().status).toBe('loading-engine');
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.session.getCompileState()).toEqual({ status: 'stopped', pdf: null, pdfFresh: false });
    loaded();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.session.getCompileState().status).toBe('stopped');
    expect(h.compiler.runs).toHaveLength(0);
    warmUp.mockRestore();
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'ok' });
  });

  it('does nothing when no compile runs, and emits nothing once the session is closed', async () => {
    const h = await open({ main: doc('Good') });
    h.session.stopCompile();
    expect(h.session.getCompileState()).toEqual({ status: 'idle' });
    const good = await compileAndWait(h);
    const seen = h.states.length;
    h.session.stopCompile();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.session.getCompileState()).toBe(good);
    expect(h.states).toHaveLength(seen);

    h.editor.setText('main.tex', LOOP);
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(1000);
    const before = h.states.length;
    const closing = h.session.close();
    h.session.stopCompile();
    await closing;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.states).toHaveLength(before);
  });
});

describe('ProjectSession compile outcomes', () => {
  it('gives no-main-file without calling the compiler when no file has \\documentclass', async () => {
    const h = await open({ main: 'just some text, no preamble' });
    const done = await compileAndWait(h);
    expect(done).toMatchObject({ outcome: 'no-main-file', passes: 0 });
    expect(h.compiler.runs).toHaveLength(0);
    expect(h.compiler.warmUpCalls).toBe(0);
  });

  it('says whether the PDF shown is this compile\'s own (pdfFresh), for every outcome', async () => {
    const h = await open({ main: doc('Good') });
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'ok', pdfFresh: true });
    h.compiler.failNetwork();
    const net = await compileAndWait(h);
    expect(net).toMatchObject({ outcome: 'network-error', pdfFresh: false });
    expect(text(net.pdf)).toContain('(Good) Tj');
    h.editor.setText('main.tex', 'no preamble any more');
    const none = await compileAndWait(h);
    expect(none).toMatchObject({ outcome: 'no-main-file', pdfFresh: false });
    expect(text(none.pdf)).toContain('(Good) Tj');
  });

  it('a compile that fails before running anything has no fresh PDF either', async () => {
    const h = await open({ main: doc('Good') });
    h.compiler.warmUp = () => Promise.reject(new Error('no WebAssembly'));
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'latex-error', pdf: null, pdfFresh: false });
  });

  it('compiles another file with \\documentclass when the configured main file has none', async () => {
    const h = await open({ main: 'not a document' });
    h.editor.createText('paper.tex', doc('Paper'));
    const done = await compileAndWait(h);
    expect(done.outcome).toBe('ok');
    expect(h.compiler.runs[0]?.mainFile).toBe('paper.tex');
  });

  it('gives network-error when the engine cannot be loaded, and a retry loads it', async () => {
    const h = await open({ main: doc('Net') });
    const warmUp = vi.spyOn(h.compiler, 'warmUp').mockImplementation(() => Promise.reject(new CompilerNetworkError('the download stalled')));
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'network-error', diagnostics: [], pdf: null });
    expect(h.compiler.runs).toHaveLength(0);
    warmUp.mockRestore();
    h.states.length = 0;
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'ok' });
    expect(h.states[0]?.status).toBe('loading-engine');
  });

  it('says when the engine could not be loaded because a part of the app itself did not arrive', async () => {
    const h = await open({ main: doc('Net') });
    const warmUp = vi.spyOn(h.compiler, 'warmUp').mockImplementation(() => Promise.reject(new CompilerNetworkError('the engine’s program', true)));
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'network-error', diagnostics: [], appPartMissing: true });
    warmUp.mockImplementation(() => Promise.reject(new CompilerNetworkError('the download stalled')));
    expect(await compileAndWait(h)).not.toHaveProperty('appPartMissing');
    warmUp.mockRestore();
    expect(await compileAndWait(h)).toMatchObject({ outcome: 'ok' });
  });

  it('gives network-error on CompilerNetworkError, and a retry works', async () => {
    const h = await open({ main: doc('Net') });
    h.compiler.failNetwork();
    const failed = await compileAndWait(h);
    expect(failed).toMatchObject({ outcome: 'network-error', diagnostics: [] });
    const retried = await compileAndWait(h);
    expect(retried.outcome).toBe('ok');
    expect(text(retried.pdf)).toContain('(Net) Tj');
  });

  it('by default shows the PDF of a compile that went on past its errors, points at the line, and recovers', async () => {
    const h = await open({ main: doc('Good') });
    const good = await compileAndWait(h);
    h.editor.setText('main.tex', doc('Bad', '\\undefinedCommand'));
    const bad = await compileAndWait(h);
    expect(bad.outcome).toBe('latex-error');
    expect(bad.pdf).not.toBe(good.pdf);
    expect(text(bad.pdf)).toContain('(Bad) Tj');
    expect(bad.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', file: 'main.tex', line: 4 }));
    h.editor.setText('main.tex', doc('Fixed'));
    const fixed = await compileAndWait(h);
    expect(fixed.outcome).toBe('ok');
    expect(text(fixed.pdf)).toContain('(Fixed) Tj');
  });

  it('with stop on the first error keeps the previous PDF on a LaTeX error, points at the line, and recovers', async () => {
    const h = await open({ main: doc('Good') });
    h.session.setCompileChoices({ stopOnFirstError: true });
    await vi.advanceTimersByTimeAsync(5000);
    const good = await compileAndWait(h);
    h.editor.setText('main.tex', doc('Bad', '\\undefinedCommand'));
    const bad = await compileAndWait(h);
    expect(bad.outcome).toBe('latex-error');
    expect(bad.pdf).toBe(good.pdf);
    expect(bad.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', file: 'main.tex', line: 4 }));
    h.editor.setText('main.tex', doc('Fixed'));
    const fixed = await compileAndWait(h);
    expect(fixed.outcome).toBe('ok');
    expect(text(fixed.pdf)).toContain('(Fixed) Tj');
  });

  it('reports an unexpected failure while reading the project as an error, and keeps working', async () => {
    const h = await open({ main: doc('Read') });
    const readText = h.editor.readText.bind(h.editor);
    h.editor.readText = () => {
      throw new Error('adapter broke');
    };
    const failed = await compileAndWait(h);
    expect(failed).toMatchObject({ outcome: 'latex-error', diagnostics: [expect.objectContaining({ message: 'adapter broke' })] });
    h.editor.readText = readText;
    expect((await compileAndWait(h)).outcome).toBe('ok');
  });

  it('passes aux outputs back in on the next run, so a body edit is one pass', async () => {
    const h = await open({ main: doc('Aux') });
    await compileAndWait(h);
    const auxOut = h.compiler.runs.at(-1)?.files.get('main.aux');
    h.compiler.runs.length = 0;
    h.editor.setText('main.tex', doc('Aux', 'more body text'));
    const done = await compileAndWait(h);
    expect(done.passes).toBe(1);
    expect(h.compiler.runs).toHaveLength(1);
    expect(h.compiler.runs[0]?.files.get('main.aux')).toEqual(auxOut);
  });
});

describe('ProjectSession persistence', () => {
  it('autosaves 1,000 ms after the last change', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    const saves = h.store.saves;
    h.editor.setText('main.tex', doc('S1'));
    await vi.advanceTimersByTimeAsync(600);
    h.editor.setText('main.tex', doc('S2'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS - 1);
    expect(h.store.saves).toBe(saves);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.store.saves).toBe(saves + 1);
    const stored = await h.store.load(h.session.id);
    const reopened = h.ports.documents.decode(stored?.state ?? new Uint8Array());
    expect(reopened.readText('main.tex')).toContain('S2');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.store.saves).toBe(saves + 1);
  });

  it('accumulates fetched TeX files into the saved prefetch and sends them on later runs', async () => {
    const h = await open({ main: '\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nx\n\\end{document}\n' });
    await compileAndWait(h);
    await h.session.flush();
    const first = await h.store.load(h.session.id);
    expect([...(first?.prefetch ?? [])].sort()).toEqual(['tex/latex/base/article.cls', 'tex/latex/tikz/tikz.sty']);

    h.editor.setText('main.tex', '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nx\n\\end{document}\n');
    await compileAndWait(h);
    expect(h.compiler.runs.at(-1)?.prefetch).toEqual(expect.arrayContaining(['tex/latex/tikz/tikz.sty']));
    await h.session.flush();
    const second = await h.store.load(h.session.id);
    expect([...(second?.prefetch ?? [])].sort()).toEqual([
      'tex/latex/amsmath/amsmath.sty',
      'tex/latex/base/article.cls',
      'tex/latex/tikz/tikz.sty',
    ]);
    expect(second?.aux.has('main.aux')).toBe(true);
  });

  it('restores aux and prefetch when the project is opened again', async () => {
    const h = await open({ main: doc('Again') });
    await compileAndWait(h);
    await h.session.close();
    const app = createApp(h.ports);
    const again = await app.openProject(h.session.id);
    again.compileNow();
    await vi.advanceTimersByTimeAsync(5000);
    const run = h.compiler.runs.at(-1);
    expect(run?.files.has('main.aux')).toBe(true);
    expect(run?.prefetch).toContain('tex/latex/base/article.cls');
    await again.close();
  });

  it('flush() saves pending changes at once', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Flushed'));
    const saves = h.store.saves;
    await h.session.flush();
    expect(h.store.saves).toBe(saves + 1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.store.saves).toBe(saves + 1);
  });

  it('flush() hands the store its save before returning, even while an earlier save is still running', async () => {
    // At page hide no later task may run: the save must reach the store in the calling task.
    const h = await open();
    h.session.setAutoCompile(false);
    const save = h.store.save.bind(h.store);
    const pending: (() => void)[] = [];
    const started: string[] = [];
    h.store.save = (p, check) => {
      started.push(h.ports.documents.decode(p.state).readText('main.tex'));
      return new Promise<Saved>((resolve) => pending.push(() => resolve(save(p, check))));
    };
    h.editor.setText('main.tex', doc('Autosaved'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(started).toHaveLength(1);
    expect(h.session.getSaveState()).toEqual({ status: 'saving' });

    h.editor.setText('main.tex', doc('Typed at page hide'));
    const flushed = h.session.flush();
    expect(started).toHaveLength(2);
    expect(started[1]).toContain('Typed at page hide');

    for (const release of pending) release();
    await flushed;
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
    const stored = await h.store.load(h.session.id);
    expect(h.ports.documents.decode(stored?.state ?? new Uint8Array()).readText('main.tex')).toContain('Typed at page hide');
  });

  it('a save that fails after a later one started leaves the state to the later one', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    const save = h.store.save.bind(h.store);
    const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
    h.store.save = (p, check) => new Promise<Saved>((resolve, reject) => pending.push({ resolve: () => resolve(save(p, check)), reject }));
    h.editor.setText('main.tex', doc('One'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    h.editor.setText('main.tex', doc('Two'));
    const flushed = h.session.flush();
    pending[0]?.reject(new Error('aborted'));
    await vi.advanceTimersByTimeAsync(0);
    // The newer save holds every change, so the older failure is not the last word.
    expect(h.session.getSaveState()).toEqual({ status: 'saving' });
    pending[1]?.resolve();
    await flushed;
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
  });

  it('flush() rejects when the store fails, and a later flush retries', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    const save = h.store.save.bind(h.store);
    let fail = true;
    h.store.save = async (p, check) => {
      if (fail) throw new Error('disk full');
      return save(p, check);
    };
    h.editor.setText('main.tex', doc('Retry'));
    await expect(h.session.flush()).rejects.toThrow('disk full');
    fail = false;
    await h.session.flush();
    const stored = await h.store.load(h.session.id);
    expect(h.ports.documents.decode(stored?.state ?? new Uint8Array()).readText('main.tex')).toContain('Retry');
  });
});

describe('ProjectSession save state', () => {
  /** Replaces the store's save with one that rejects with `error` while `failing()` is true. */
  function failingStore(h: Harness, error: unknown, failing: () => boolean): void {
    const save = h.store.save.bind(h.store);
    h.store.save = async (p, check) => {
      if (failing()) throw error;
      return save(p, check);
    };
  }

  function quotaError(): Error {
    const e = new Error('The quota has been exceeded.');
    e.name = 'QuotaExceededError';
    return e;
  }

  it('starts saved, is unsaved after a change, saving while the store works, then saved', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
    const seen: SaveState[] = [];
    h.session.onSaveState((s) => seen.push(s));
    h.editor.setText('main.tex', doc('S1'));
    expect(h.session.getSaveState()).toEqual({ status: 'unsaved' });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
    expect(seen.map((s) => s.status)).toEqual(['unsaved', 'saving', 'saved']);
  });

  it('a rejected autosave gives error with reason storage-full for a QuotaExceededError', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    failingStore(h, quotaError(), () => true);
    h.editor.setText('main.tex', doc('Full'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState()).toEqual({
      status: 'error',
      reason: 'storage-full',
      message: 'The quota has been exceeded.',
    });
  });

  it('a rejected autosave with any other error gives reason other', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    failingStore(h, new Error('database closed'), () => true);
    h.editor.setText('main.tex', doc('Other'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState()).toEqual({ status: 'error', reason: 'other', message: 'database closed' });
  });

  it('after an error, the next change retries, and success gives saved', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    let failing = true;
    failingStore(h, quotaError(), () => failing);
    h.editor.setText('main.tex', doc('First'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState().status).toBe('error');
    const seen: SaveState[] = [];
    h.session.onSaveState((s) => seen.push(s));

    failing = false;
    const saves = h.store.saves;
    h.editor.setText('main.tex', doc('Second'));
    // The error stays visible until a save succeeds.
    expect(h.session.getSaveState().status).toBe('error');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.store.saves).toBe(saves + 1);
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
    expect(seen.map((s) => s.status)).toEqual(['saving', 'saved']);
    const stored = await h.store.load(h.session.id);
    expect(h.ports.documents.decode(stored?.state ?? new Uint8Array()).readText('main.tex')).toContain('Second');
  });

  it('after an error, flush() retries; it still rejects with the store error while the store fails', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    let failing = true;
    const error = quotaError();
    failingStore(h, error, () => failing);
    h.editor.setText('main.tex', doc('Flush'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState().status).toBe('error');

    await expect(h.session.flush()).rejects.toBe(error);
    expect(h.session.getSaveState()).toMatchObject({ status: 'error', reason: 'storage-full' });

    failing = false;
    await h.session.flush();
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
  });

  it('a change during a save leaves the state unsaved, not saved, when that save ends', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    const save = h.store.save.bind(h.store);
    let release: () => void = () => {};
    h.store.save = (p, check) =>
      new Promise<Saved>((resolve) => {
        release = () => resolve(save(p, check));
      });
    h.editor.setText('main.tex', doc('A'));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState()).toEqual({ status: 'saving' });
    h.editor.setText('main.tex', doc('B'));
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.session.getSaveState()).toEqual({ status: 'unsaved' });
    h.store.save = save;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(h.session.getSaveState()).toEqual({ status: 'saved' });
  });

  it('stops calling a listener once it unsubscribes, and emits nothing after close', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    const seen: SaveState[] = [];
    const off = h.session.onSaveState((s) => seen.push(s));
    h.editor.setText('main.tex', doc('X'));
    off();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(seen.map((s) => s.status)).toEqual(['unsaved']);

    const after: SaveState[] = [];
    h.session.onSaveState((s) => after.push(s));
    h.editor.setText('main.tex', doc('Y'));
    after.length = 0;
    await h.session.close();
    expect(after).toEqual([]);
  });
});

describe('ProjectSession text encodings', () => {
  it('gives the compiler each text file in its own encoding', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.createText('latin.tex', 'café\n', 'windows-1252');
    const done = await compileAndWait(h);
    expect(done.outcome).toBe('ok');
    expect([...(h.compiler.runs[0]?.files.get('latin.tex') ?? [])]).toEqual([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    expect(done.diagnostics).toEqual([]);
  });

  it('compiles a windows-1252 main file', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.remove('main.tex');
    h.editor.createText('talk.tex', doc('Universität'), 'windows-1252');
    const done = await compileAndWait(h);
    expect(done.outcome).toBe('ok');
    expect(h.compiler.runs[0]?.mainFile).toBe('talk.tex');
  });

  it('warns about characters a file\'s encoding cannot hold, naming the file, the count and the first line', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.createText('latin.tex', 'café\nline two 你好\n🎉\n', 'windows-1252');
    const done = await compileAndWait(h);
    expect([...(h.compiler.runs[0]?.files.get('latin.tex') ?? [])].slice(-6)).toEqual([0x20, 0x3f, 0x3f, 0x0a, 0x3f, 0x0a]);
    const warning = done.diagnostics.find((d) => d.file === 'latin.tex');
    expect(warning).toEqual({ severity: 'warning', file: 'latin.tex', line: 2, message: unencodableMessage(3, 'windows-1252') });
    expect(readUnencodable(warning?.message ?? '')).toEqual({ count: 3, encoding: 'windows-1252' });
  });

  it('warns about unencodable characters on a LaTeX error too', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.createText('latin.tex', '你', 'windows-1252');
    h.editor.setText('main.tex', doc('Bad', '\\undefinedCommand'));
    const done = await compileAndWait(h);
    expect(done.outcome).toBe('latex-error');
    expect(done.diagnostics.some((d) => d.file === 'latin.tex' && d.severity === 'warning')).toBe(true);
  });
});

describe('ProjectSession binaries', () => {
  it('stores added binaries by hash and reads them back byte for byte', async () => {
    const h = await open();
    const bytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 256);
    await h.session.addBinary('img\\fig.png', bytes);
    const entry = h.session.document.listFiles().get('img/fig.png');
    expect(entry).toMatchObject({ kind: 'binary', size: 300 });
    expect(h.session.readBinary('img/fig.png')).toEqual(bytes);
    await h.session.flush();
    const stored = await h.store.load(h.session.id);
    expect(entry?.kind === 'binary' ? stored?.blobs.get(entry.hash) : null).toEqual(bytes);
  });

  it('passes binaries to the compiler', async () => {
    const h = await open({ main: doc('Fig') });
    await h.session.addBinary('fig.png', Uint8Array.from([1, 2, 3]));
    await compileAndWait(h);
    expect(h.compiler.runs[0]?.files.get('fig.png')).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it('drops blobs no file points at when saving', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    await h.session.addBinary('a.png', Uint8Array.from([9]));
    h.session.document.remove('a.png');
    await h.session.flush();
    expect((await h.store.load(h.session.id))?.blobs.size).toBe(0);
  });

  it('throws for a path that is not a binary', async () => {
    const h = await open();
    expect(() => h.session.readBinary('main.tex')).toThrow();
    expect(() => h.session.readBinary('nope.png')).toThrow();
  });
});

describe('ProjectSession close', () => {
  it('close() during a compile resolves, leaves nothing running and emits nothing afterwards', async () => {
    const h = await open({ delayMs: 1000, main: doc('Closing') });
    let after = 0;
    h.session.compileNow();
    await vi.advanceTimersByTimeAsync(10);
    expect(h.compiler.inFlight).toBe(1);
    h.session.onCompileState(() => {
      after++;
    });
    const before = h.states.length;
    const stateBefore = h.session.getCompileState();
    let closed = false;
    const closing = h.session.close().then(() => {
      closed = true;
    });
    h.editor.setText('main.tex', doc('Late'));
    // close() ends the run in flight and waits for nothing of it.
    await vi.advanceTimersByTimeAsync(0);
    expect(h.compiler.inFlight).toBe(0);
    expect(closed).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    await closing;
    expect(closed).toBe(true);
    expect(h.compiler.inFlight).toBe(0);
    expect(h.compiler.runs).toHaveLength(1);
    expect(h.states.length).toBe(before);
    expect(after).toBe(0);
    expect(h.session.getCompileState()).toBe(stateBefore);
  });

  it('close() saves unsaved changes', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Unsaved'));
    await h.session.close();
    const stored = await h.store.load(h.session.id);
    expect(h.ports.documents.decode(stored?.state ?? new Uint8Array()).readText('main.tex')).toContain('Unsaved');
  });

  it('close() cancels a pending compile and can be called twice', async () => {
    const h = await open();
    h.editor.setText('main.tex', doc('Pending'));
    await vi.advanceTimersByTimeAsync(100);
    await Promise.all([h.session.close(), h.session.close()]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.compiler.runs).toHaveLength(0);
    expect(h.done()).toHaveLength(0);
  });

  it('refuses to add binaries after close', async () => {
    const h = await open();
    await h.session.close();
    await expect(h.session.addBinary('x.png', Uint8Array.from([1]))).rejects.toThrow();
  });
});

describe('ProjectSession versions', () => {
  async function storedVersions(h: Harness) {
    const stored = await h.store.load(h.session.id);
    return h.ports.documents.decode(stored?.state ?? new Uint8Array()).listVersions();
  }

  it('makes an automatic version at most every 600,000 ms, and only when something changed', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    await vi.advanceTimersByTimeAsync(AUTO_VERSION_MS * 2);
    expect(h.session.document.listVersions()).toHaveLength(0);

    h.editor.setText('main.tex', doc('First'));
    await vi.advanceTimersByTimeAsync(AUTO_VERSION_MS - 1);
    expect(h.session.document.listVersions()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.session.document.listVersions()).toHaveLength(1);
    // Saved like any change.
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
    expect(await storedVersions(h)).toHaveLength(1);

    // Nothing changed since: no version, however long it stays open.
    await vi.advanceTimersByTimeAsync(AUTO_VERSION_MS * 3);
    expect(h.session.document.listVersions()).toHaveLength(1);

    // Edits every 100 s for 20 minutes: two versions, 600 s apart.
    for (let i = 0; i < 12; i++) {
      h.editor.setText('main.tex', doc(`Edit ${i}`));
      await vi.advanceTimersByTimeAsync(100_000);
    }
    const versions = h.session.document.listVersions();
    expect(versions).toHaveLength(3);
    for (let i = 1; i < versions.length; i++) {
      expect((versions[i]?.at ?? 0) - (versions[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(AUTO_VERSION_MS);
    }
    expect(versions.every((v) => v.label === null)).toBe(true);
    await h.session.close();
  });

  it('close() makes a version when there are changes since the last one, and none otherwise', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Closing'));
    await h.session.close();
    const versions = await storedVersions(h);
    expect(versions).toHaveLength(1);
    expect(versions[0]?.label).toBeNull();

    const again = await createApp(h.ports).openProject(h.session.id);
    await again.close();
    expect(await storedVersions(h)).toHaveLength(1);
  });

  it('close() makes no second version when the automatic one already holds every change', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Once'));
    await vi.advanceTimersByTimeAsync(AUTO_VERSION_MS);
    expect(h.session.document.listVersions()).toHaveLength(1);
    await h.session.close();
    expect(await storedVersions(h)).toHaveLength(1);
  });

  it("createVersion('draft 1') is labelled and saved; with no label and no change it returns the last version", async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    h.editor.setText('main.tex', doc('Draft'));
    const v = h.session.createVersion('draft 1');
    expect(v.label).toBe('draft 1');
    expect(v.at).toBe(Date.now());
    expect(h.session.document.listVersions()).toEqual([v]);
    expect(h.session.createVersion()).toEqual(v);
    await h.session.flush();
    expect(await storedVersions(h)).toEqual([v]);
    // The labelled version counts as the last one: no automatic version follows without a change.
    await vi.advanceTimersByTimeAsync(AUTO_VERSION_MS * 2);
    expect(h.session.document.listVersions()).toHaveLength(1);
    await h.session.close();
    expect(await storedVersions(h)).toHaveLength(1);
  });

  it('createVersion throws after close', async () => {
    const h = await open();
    await h.session.close();
    expect(() => h.session.createVersion('late')).toThrow();
  });

  it('saving keeps the blobs in referencedHashes() and drops the rest', async () => {
    const h = await open();
    h.session.setAutoCompile(false);
    const bytes = (seed: number) => Uint8Array.from({ length: 64 }, (_, i) => (i * seed + 3) % 256);
    const hashOf = (path: string) => {
      const e = h.session.document.listFiles().get(path);
      return e?.kind === 'binary' ? e.hash : '';
    };
    await h.session.addBinary('labelled.png', bytes(3));
    const labelled = hashOf('labelled.png');
    h.session.createVersion('with the figure');
    h.session.document.remove('labelled.png');

    await h.session.addBinary('unlabelled.png', bytes(5));
    const unlabelled = hashOf('unlabelled.png');
    h.session.createVersion();
    h.session.document.remove('unlabelled.png');

    await h.session.addBinary('gone.png', bytes(7));
    const gone = hashOf('gone.png');
    h.session.document.remove('gone.png');

    await h.session.addBinary('current.png', bytes(9));
    const current = hashOf('current.png');

    await h.session.flush();
    const stored = await h.store.load(h.session.id);
    const kept = new Set(stored?.blobs.keys());
    expect(kept).toEqual(new Set(h.session.document.referencedHashes()));
    expect(kept).toEqual(new Set([labelled, current]));
    expect(kept.has(unlabelled)).toBe(false);
    expect(kept.has(gone)).toBe(false);
    expect(stored?.blobs.get(labelled)).toEqual(bytes(3));
  });
});
