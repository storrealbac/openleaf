import { startPlan } from '@core/domain';
import { describe, expect, it } from 'vitest';
import { FakeCompiler } from './testing/fake-compiler';
import { CompilerNetworkError, type ToolResult } from './compiler-port';
import { runCompile, type CompileInput } from './compile-loop';

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | null | undefined) => (b ? new TextDecoder().decode(b) : '');

/** An engine run's result with these log lines and outputs (text files). */
function engineResult(exitCode: number, log: readonly string[], outputs: Record<string, string>): ToolResult {
  return {
    exitCode,
    log: `${log.join('\n')}\n`,
    outputs: new Map(Object.entries(outputs).map(([path, body]) => [path, utf8(body)])),
    fetchedTexFiles: [],
    treeFetches: 0,
    ms: 1,
  };
}
const MAIN = '\\documentclass{article}\n\\begin{document}\n\\section{Hello}\n\\end{document}\n';

function input(compiler: FakeCompiler, over: Partial<CompileInput> = {}): CompileInput {
  return {
    compiler,
    engine: 'pdflatex',
    mainFile: 'main.tex',
    sources: new Map([['main.tex', utf8(MAIN)]]),
    aux: new Map(),
    prefetch: [],
    plan: undefined,
    previousPdf: null,
    previousSynctex: null,
    options: { haltOnError: false, draft: false },
    onPass: () => {},
    signal: new AbortController().signal,
    ...over,
  };
}

describe('runCompile', () => {
  it('runs the engine until the aux files settle and returns the PDF', async () => {
    const compiler = new FakeCompiler();
    const out = await runCompile(input(compiler));
    expect(compiler.runs.map((r) => r.tool)).toEqual(['pdflatex', 'pdflatex']);
    expect(out?.state).toMatchObject({ status: 'done', outcome: 'ok', passes: 2, diagnostics: [] });
    expect(text(out?.state.pdf)).toContain('(Hello) Tj');
    expect(out?.aux.has('main.aux')).toBe(true);
    expect(out?.aux.has('main.pdf')).toBe(false);
  });

  it('passes aux outputs back in on the next run, and carries the plan', async () => {
    const compiler = new FakeCompiler();
    const first = await runCompile(input(compiler));
    compiler.runs.length = 0;
    const second = await runCompile(input(compiler, { aux: first?.aux, plan: first?.plan }));
    expect(compiler.runs).toHaveLength(1);
    expect(compiler.runs[0]?.files.get('main.aux')).toEqual(first?.aux.get('main.aux'));
    expect(second?.state.passes).toBe(1);
  });

  it('reports the PDF of each finished pass while the next one runs', async () => {
    const compiler = new FakeCompiler();
    const passes: { pass: number; pdf: string }[] = [];
    await runCompile(input(compiler, { previousPdf: utf8('old'), onPass: (pass, pdf) => passes.push({ pass, pdf: text(pdf) }) }));
    expect(passes).toHaveLength(2);
    expect(passes[0]).toEqual({ pass: 1, pdf: 'old' });
    expect(passes[1]?.pass).toBe(2);
    expect(passes[1]?.pdf).toContain('(Hello) Tj');
  });

  it('never ends on an older PDF than one it showed while it ran', async () => {
    // Pass 1 writes a PDF and the planner asks for pass 2, which shows that PDF; then pass 2 fails
    // (a tree file it needs cannot be fetched, or TeX gives up). The pane must not go back to `old`.
    const pass1 = engineResult(0, ['(./main.tex', ')'], { 'main.pdf': 'pass one', 'main.synctex.gz': 'pass one synctex', 'main.aux': '\\relax' });
    const gaveUp = engineResult(1, ['(./main.tex', '! Emergency stop.', '==> Fatal error occurred', ')'], {});
    for (const second of [new CompilerNetworkError('tree file'), gaveUp]) {
      const compiler = new FakeCompiler().enqueue(pass1, second);
      const shown: string[] = [];
      const out = await runCompile(
        input(compiler, { previousPdf: utf8('old'), previousSynctex: utf8('old synctex'), onPass: (_pass, pdf) => shown.push(text(pdf)) }),
      );
      expect(compiler.runs).toHaveLength(2);
      shown.push(text(out?.state.pdf));
      expect(shown).toEqual(['old', 'pass one', 'pass one']);
      // The positions for a jump belong to the PDF that stays.
      expect(text(out?.state.synctex)).toBe('pass one synctex');
      expect(out?.state.pdfFresh).toBe(false);
      // Aux files and plan are carried only from a compile whose own end is shown.
      expect(out?.aux.size).toBe(0);
    }
  });

  it('passes the compile options to every engine run and to no helper', async () => {
    const compiler = new FakeCompiler();
    const main = '\\documentclass{article}\\begin{document}\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}';
    const bib = '@book{k, title={T}}';
    const options = { haltOnError: true, draft: true };
    await runCompile(input(compiler, { sources: new Map([['main.tex', utf8(main)], ['refs.bib', utf8(bib)]]), options }));
    expect(compiler.runs.map((r) => r.tool)).toContain('bibtex');
    for (const run of compiler.runs) {
      if (run.tool === 'bibtex') expect(run.options).toBeUndefined();
      else expect(run.options).toEqual(options);
    }
    // Each run has its own copy.
    expect(compiler.runs[0]?.options).not.toBe(options);
  });

  it('runs bibtex for a bibliography and feeds the .bbl to the engine', async () => {
    const compiler = new FakeCompiler();
    const main = '\\documentclass{article}\\begin{document}\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}';
    const out = await runCompile(
      input(compiler, { sources: new Map([['main.tex', utf8(main)], ['refs.bib', utf8('@book{k, title={T}}')]]) }),
    );
    expect(compiler.runs.map((r) => r.tool)).toEqual(['pdflatex', 'bibtex', 'pdflatex']);
    expect(compiler.runs[2]?.files.has('main.bbl')).toBe(true);
    expect(out?.state.outcome).toBe('ok');
  });

  describe('by default, going on past errors', () => {
    it('shows the PDF the run wrote, says there were errors, and lists the error with its line', async () => {
      const compiler = new FakeCompiler();
      const broken = '\\documentclass{article}\n\\begin{document}\n\\undefinedMacro\n\\section{After}\n\\end{document}\n';
      const out = await runCompile(
        input(compiler, { sources: new Map([['main.tex', utf8(broken)]]), previousPdf: utf8('good'), previousSynctex: utf8('st') }),
      );
      expect(out?.state).toMatchObject({ status: 'done', outcome: 'latex-error' });
      expect(text(out?.state.pdf)).toContain('(After) Tj');
      // The new PDF never shows with the SyncTeX data of another one: this run wrote none.
      expect(out?.state.synctex).toBeNull();
      expect(out?.state.diagnostics).toEqual([expect.objectContaining({ severity: 'error', file: 'main.tex', line: 3 })]);
    });

    it('shows the SyncTeX data of the run that wrote the PDF', async () => {
      const compiler = new FakeCompiler().setHandler(() =>
        engineResult(1, ['(./main.tex', '! Undefined control sequence.', 'l.3 \\foo', ')'], { 'main.pdf': 'recovered', 'main.synctex.gz': 'its synctex', 'main.aux': '\\relax' }),
      );
      const out = await runCompile(input(compiler, { previousPdf: utf8('good'), previousSynctex: utf8('old synctex') }));
      expect(text(out?.state.pdf)).toBe('recovered');
      expect(text(out?.state.synctex)).toBe('its synctex');
    });

    it('lists each of several errors, with its own line', async () => {
      const lines = ['(./main.tex'];
      for (const n of [3, 7, 12]) lines.push('! Undefined control sequence.', `l.${n} \\foo${n}`, '');
      lines.push(')');
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, lines, { 'main.pdf': 'recovered', 'main.aux': '\\relax' }));
      const out = await runCompile(input(compiler));
      expect(out?.state.diagnostics.map((d) => [d.file, d.line])).toEqual([['main.tex', 3], ['main.tex', 7], ['main.tex', 12]]);
    });

    it('lists thousands of errors, each with its line, in bounded time', async () => {
      const lines = ['(./main.tex'];
      for (let n = 1; n <= 5000; n++) lines.push('! Undefined control sequence.', `l.${n + 10} \\nosuch${n}`, '', 'x'.repeat(60));
      lines.push(')');
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, lines, { 'main.pdf': 'recovered', 'main.aux': '\\relax' }));
      const started = performance.now();
      const out = await runCompile(input(compiler));
      const ms = performance.now() - started;
      const errors = out?.state.diagnostics.filter((d) => d.severity === 'error') ?? [];
      expect(errors).toHaveLength(5000);
      expect(errors.every((d, i) => d.line === i + 11 && d.file === 'main.tex')).toBe(true);
      expect(ms).toBeLessThan(3000);
    });

    it('reruns while the aux files change and runs the helpers, as for a document without errors', async () => {
      const compiler = new FakeCompiler();
      const main = '\\documentclass{article}\n\\begin{document}\n\\undefinedMacro\n\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n';
      const out = await runCompile(input(compiler, { sources: new Map([['main.tex', utf8(main)], ['refs.bib', utf8('@book{k, title={T}}')]]) }));
      expect(compiler.runs.map((r) => r.tool)).toEqual(['pdflatex', 'bibtex', 'pdflatex']);
      expect(out?.state).toMatchObject({ outcome: 'latex-error', passes: 2 });
    });

    it('carries the aux files and plan of a compile that went on past its errors', async () => {
      const compiler = new FakeCompiler();
      const broken = '\\documentclass{article}\n\\begin{document}\n\\undefinedMacro\n\\end{document}\n';
      const first = await runCompile(input(compiler, { sources: new Map([['main.tex', utf8(broken)]]) }));
      expect(text(first?.aux.get('main.aux'))).toContain('\\relax');
      compiler.runs.length = 0;
      await runCompile(input(compiler, { sources: new Map([['main.tex', utf8(broken)]]), aux: first?.aux, plan: first?.plan }));
      // The aux files are those of last time: one pass.
      expect(compiler.runs).toHaveLength(1);
      expect(compiler.runs[0]?.files.get('main.aux')).toEqual(first?.aux.get('main.aux'));
    });

    for (const [kind, fatal] of [
      ['an emergency stop (a missing \\input file)', ["! LaTeX Error: File `missing.tex' not found.", '', '! Emergency stop.', '<read *> ', '*** (cannot \\read from terminal in nonstop modes)']],
      ["TeX's limit of 100 errors in a paragraph", ['! Undefined control sequence.', 'l.40 \\foo', '(That makes 100 errors; please try again.)']],
      ['a fatal error', ['! TeX capacity exceeded, sorry [main memory size=5000000].', '!  ==> Fatal error occurred, no output PDF file produced!']],
      ['a document with no \\end', ['! Emergency stop.', '<*> main.tex', '*** (job aborted, no legal \\end found)']],
    ] as const) {
      it(`keeps the last good PDF, aux files and plan after ${kind}, even when the run wrote part of a PDF`, async () => {
        const compiler = new FakeCompiler().setHandler(() =>
          engineResult(1, ['(./main.tex', ...fatal, ')'], { 'main.pdf': 'partial', 'main.synctex.gz': 'partial', 'main.aux': '\\relax % half' }),
        );
        const prevAux = new Map([['main.aux', utf8('\\relax\n')]]);
        const plan = startPlan('pdflatex', 'main.tex');
        const out = await runCompile(input(compiler, { previousPdf: utf8('good'), previousSynctex: utf8('st'), aux: prevAux, plan }));
        expect(out?.state.outcome).toBe('latex-error');
        expect(text(out?.state.pdf)).toBe('good');
        expect(text(out?.state.synctex)).toBe('st');
        expect(out?.aux).toEqual(prevAux);
        expect(out?.plan).toBe(plan);
        expect(compiler.runs).toHaveLength(1);
        expect(out?.state.diagnostics.some((d) => d.severity === 'error')).toBe(true);
      });
    }

    it('keeps the last good PDF when the run with errors wrote no PDF', async () => {
      const compiler = new FakeCompiler().setHandler(() =>
        engineResult(1, ['(./main.tex', '! Undefined control sequence.', 'l.3 \\foo', ')', 'No pages of output.'], { 'main.aux': '\\relax' }),
      );
      const prevAux = new Map([['main.aux', utf8('\\relax\n')]]);
      const out = await runCompile(input(compiler, { previousPdf: utf8('good'), previousSynctex: utf8('st'), aux: prevAux }));
      expect(text(out?.state.pdf)).toBe('good');
      expect(text(out?.state.synctex)).toBe('st');
      expect(out?.aux).toEqual(prevAux);
    });

    it('heals aux files carried from a compile with errors: the run writes clean ones and the compile reruns on them', async () => {
      // A heading with an error left \foo in main.toc; the source is fixed now.
      const compiler = new FakeCompiler().enqueue(
        engineResult(1, ['(./main.tex (./main.toc', '! Undefined control sequence.', 'l.1 \\contentsline {section}{\\foo}', ')', ')'], {
          'main.pdf': 'with the toc error',
          'main.toc': '\\contentsline {section}{Fixed}',
        }),
        engineResult(0, ['(./main.tex (./main.toc)', ')'], { 'main.pdf': 'clean' }),
      );
      const out = await runCompile(input(compiler, { aux: new Map([['main.toc', utf8('\\contentsline {section}{\\foo}')]]) }));
      expect(compiler.runs).toHaveLength(2);
      expect(out?.state.outcome).toBe('ok');
      expect(text(out?.state.pdf)).toBe('clean');
    });
  });

  describe('with stop on the first error (haltOnError)', () => {
    const halt = { haltOnError: true, draft: false };

    it('keeps the previous PDF on a LaTeX error and points at the line', async () => {
      const compiler = new FakeCompiler();
      const broken = '\\documentclass{article}\n\\begin{document}\n\\undefinedMacro\n\\end{document}\n';
      const out = await runCompile(
        input(compiler, { sources: new Map([['main.tex', utf8(broken)]]), previousPdf: utf8('good'), previousSynctex: utf8('st'), options: halt }),
      );
      expect(out?.state).toMatchObject({ status: 'done', outcome: 'latex-error', passes: 1 });
      expect(text(out?.state.pdf)).toBe('good');
      expect(text(out?.state.synctex)).toBe('st');
      expect(out?.state.diagnostics).toEqual([expect.objectContaining({ severity: 'error', file: 'main.tex', line: 3 })]);
    });

    it('does not carry aux files or plan memory out of a failed compile', async () => {
      const compiler = new FakeCompiler();
      const broken = '\\documentclass{article}\n\\undefinedMacro\n';
      const prevAux = new Map([['main.aux', utf8('\\relax\n')]]);
      const plan = startPlan('pdflatex', 'main.tex');
      const out = await runCompile(input(compiler, { sources: new Map([['main.tex', utf8(broken)]]), aux: prevAux, plan, options: halt }));
      expect(out?.aux).toEqual(prevAux);
      expect(out?.plan).toBe(plan);
    });

    it('keeps the last good PDF even when the halted run wrote a PDF', async () => {
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, ['(./main.tex', '! Undefined control sequence.', 'l.3 \\foo', ')'], { 'main.pdf': 'partial' }));
      const out = await runCompile(input(compiler, { options: halt, previousPdf: utf8('good') }));
      expect(text(out?.state.pdf)).toBe('good');
    });

    it('compiles once more without the carried aux files when the first error is in one of them', async () => {
      const compiler = new FakeCompiler().enqueue(
        engineResult(1, ['(./main.tex (./main.toc', '! Undefined control sequence.', 'l.1 \\contentsline {section}{\\foo}', '!  ==> Fatal error occurred, no output PDF file produced!'], {}),
        engineResult(0, ['(./main.tex', ')'], { 'main.pdf': 'clean', 'main.toc': '\\contentsline {section}{Fixed}' }),
        engineResult(0, ['(./main.tex (./main.toc)', ')'], { 'main.pdf': 'clean' }),
      );
      const prevAux = new Map([['main.toc', utf8('\\contentsline {section}{\\foo}')], ['main.aux', utf8('\\relax')]]);
      const out = await runCompile(input(compiler, { aux: prevAux, plan: startPlan('pdflatex', 'main.tex'), options: halt, previousPdf: utf8('good') }));
      expect(compiler.runs).toHaveLength(3);
      expect(compiler.runs[1]?.files.has('main.toc')).toBe(false);
      expect(compiler.runs[1]?.files.has('main.aux')).toBe(false);
      expect(out?.state.outcome).toBe('ok');
      expect(text(out?.state.pdf)).toBe('clean');
      expect(text(out?.aux.get('main.toc'))).toContain('Fixed');
    });

    it('does not compile again when the first error is in a project file', async () => {
      const compiler = new FakeCompiler().setHandler(() =>
        engineResult(1, ['(./main.tex', '! Undefined control sequence.', 'l.3 \\foo', '!  ==> Fatal error occurred, no output PDF file produced!'], {}),
      );
      const prevAux = new Map([['main.toc', utf8('\\contentsline {section}{A}')]]);
      const out = await runCompile(input(compiler, { aux: prevAux, options: halt, previousPdf: utf8('good') }));
      expect(compiler.runs).toHaveLength(1);
      expect(text(out?.state.pdf)).toBe('good');
      expect(out?.aux).toEqual(prevAux);
    });
  });

  describe('pdfFresh: whether the PDF shown was written by this compile', () => {
    const fatal = ['(./main.tex', "! LaTeX Error: File `missing.tex' not found.", '', '! Emergency stop.', ')'];

    it('true for an ok compile', async () => {
      const out = await runCompile(input(new FakeCompiler(), { previousPdf: utf8('old') }));
      expect(out?.state).toMatchObject({ outcome: 'ok', pdfFresh: true });
    });

    it('true for a compile that went on past its errors', async () => {
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, ['(./main.tex', '! Undefined control sequence.', 'l.3 \\foo', ')'], { 'main.pdf': 'recovered' }));
      const out = await runCompile(input(compiler, { previousPdf: utf8('old') }));
      expect(out?.state).toMatchObject({ outcome: 'latex-error', pdfFresh: true });
      expect(text(out?.state.pdf)).toBe('recovered');
    });

    it('false for a compile that gave up, with the last good PDF kept', async () => {
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, fatal, { 'main.pdf': 'partial' }));
      const out = await runCompile(input(compiler, { previousPdf: utf8('old') }));
      expect(out?.state).toMatchObject({ outcome: 'latex-error', pdfFresh: false });
      expect(text(out?.state.pdf)).toBe('old');
    });

    it('false for a compile that gave up when no PDF was ever shown', async () => {
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, fatal, {}));
      const out = await runCompile(input(compiler));
      expect(out?.state).toMatchObject({ outcome: 'latex-error', pdf: null, pdfFresh: false });
    });

    it('false with stop on the first error, even when the halted run wrote a PDF', async () => {
      const compiler = new FakeCompiler().setHandler(() => engineResult(1, ['(./main.tex', '! Undefined control sequence.', 'l.3 \\foo', ')'], { 'main.pdf': 'partial' }));
      const out = await runCompile(input(compiler, { options: { haltOnError: true, draft: false }, previousPdf: utf8('old') }));
      expect(out?.state.pdfFresh).toBe(false);
    });

    it('false for a network error and for a compiler failure', async () => {
      const net = await runCompile(input(new FakeCompiler().failNetwork(), { previousPdf: utf8('old') }));
      expect(net?.state).toMatchObject({ outcome: 'network-error', pdfFresh: false });
      const crash = await runCompile(input(new FakeCompiler().enqueue(new Error('worker crashed')), { previousPdf: utf8('old') }));
      expect(crash?.state).toMatchObject({ outcome: 'latex-error', pdfFresh: false });
    });

    it('false for an ok compile whose runs wrote no PDF (the previous one stays)', async () => {
      const compiler = new FakeCompiler().setHandler(() => engineResult(0, ['(./main.tex', ')'], { 'main.aux': '\\relax' }));
      const out = await runCompile(input(compiler, { previousPdf: utf8('old') }));
      expect(out?.state).toMatchObject({ outcome: 'ok', pdfFresh: false });
    });
  });

  it('says when what could not be downloaded is a part of the app itself, and only then', async () => {
    const gone = await runCompile(input(new FakeCompiler().enqueue(new CompilerNetworkError('the engine’s program', true))));
    expect(gone?.state).toMatchObject({ outcome: 'network-error', appPartMissing: true });
    const texFile = await runCompile(input(new FakeCompiler().failNetwork()));
    expect(texFile?.state).not.toHaveProperty('appPartMissing');
  });

  it('reports a network error distinctly and keeps the previous PDF', async () => {
    const compiler = new FakeCompiler().failNetwork();
    const out = await runCompile(input(compiler, { previousPdf: utf8('good') }));
    expect(out?.state).toMatchObject({ status: 'done', outcome: 'network-error', diagnostics: [] });
    expect(text(out?.state.pdf)).toBe('good');
    expect(out?.state.log).toContain('network');
  });

  it('turns an unexpected compiler failure into an error diagnostic', async () => {
    const compiler = new FakeCompiler().enqueue(new Error('worker crashed'));
    const out = await runCompile(input(compiler));
    expect(out?.state.outcome).toBe('latex-error');
    expect(out?.state.diagnostics).toEqual([{ severity: 'error', file: null, line: null, message: 'worker crashed' }]);
  });

  it('accumulates fetched TeX files into the prefetch list without duplicates', async () => {
    const compiler = new FakeCompiler();
    const out = await runCompile(input(compiler, { prefetch: ['tex/latex/x/x.sty'] }));
    expect(out?.prefetch).toEqual(['tex/latex/x/x.sty', 'tex/latex/base/article.cls']);
    expect(compiler.runs[0]?.prefetch).toEqual(['tex/latex/x/x.sty']);
  });

  it('ends the run in flight and returns null when its signal is aborted', async () => {
    const compiler = new FakeCompiler().enqueue(() => new Promise<ToolResult>(() => {}));
    const stop = new AbortController();
    const compiling = runCompile(input(compiler, { signal: stop.signal }));
    expect(compiler.inFlight).toBe(1);
    stop.abort();
    expect(await compiling).toBeNull();
    expect(compiler.runs).toHaveLength(1);
    expect(compiler.inFlight).toBe(0);
  });

  it('runs nothing more and returns null when its signal is aborted as a run answers', async () => {
    const compiler = new FakeCompiler();
    const stop = new AbortController();
    compiler.enqueue((req) => {
      stop.abort();
      return compiler.simulate(req);
    });
    expect(await runCompile(input(compiler, { signal: stop.signal }))).toBeNull();
    expect(compiler.runs).toHaveLength(1);
  });

  it('never runs the engine more than 5 times', async () => {
    const compiler = new FakeCompiler();
    let n = 0;
    compiler.setHandler((req) => {
      const r = compiler.simulate(req);
      const outputs = new Map(r.outputs);
      outputs.set('main.aux', utf8(`\\relax % ${n++}`));
      return { ...r, outputs };
    });
    const out = await runCompile(input(compiler));
    expect(compiler.runs).toHaveLength(5);
    expect(out?.state.passes).toBe(5);
  });

  it('lets project sources lose to newer aux outputs of the same path', async () => {
    const compiler = new FakeCompiler();
    const main = '\\documentclass{article}\\begin{document}\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}';
    await runCompile(
      input(compiler, {
        sources: new Map([['main.tex', utf8(main)], ['refs.bib', utf8('@book{k,}')], ['main.bbl', utf8('stale from zip')]]),
      }),
    );
    expect(text(compiler.runs.at(-1)?.files.get('main.bbl'))).toContain('thebibliography');
  });
});
