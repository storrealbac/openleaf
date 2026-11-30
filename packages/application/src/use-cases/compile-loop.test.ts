import { startPlan } from '@core/domain';
import { describe, expect, it } from 'vitest';
import { FakeCompiler } from '../testing/index';
import { runCompile, type CompileInput } from './compile-loop';

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | null | undefined) => (b ? new TextDecoder().decode(b) : '');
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
    isCancelled: () => false,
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

  it('keeps the previous PDF on a LaTeX error and points at the line', async () => {
    const compiler = new FakeCompiler();
    const broken = '\\documentclass{article}\n\\begin{document}\n\\undefinedMacro\n\\end{document}\n';
    const out = await runCompile(
      input(compiler, { sources: new Map([['main.tex', utf8(broken)]]), previousPdf: utf8('good'), previousSynctex: utf8('st') }),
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
    const out = await runCompile(input(compiler, { sources: new Map([['main.tex', utf8(broken)]]), aux: prevAux, plan }));
    expect(out?.aux).toEqual(prevAux);
    expect(out?.plan).toBe(plan);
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

  it('stops after the current run and returns null when cancelled', async () => {
    const compiler = new FakeCompiler();
    let cancelled = false;
    const out = await runCompile(
      input(compiler, {
        onPass: () => {
          cancelled = true;
        },
        isCancelled: () => cancelled,
      }),
    );
    expect(out).toBeNull();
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
