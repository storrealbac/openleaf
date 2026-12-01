// Errors on the real engine, through the core's compile loop: by default the
// engine goes on past an error and the loop shows the PDF it wrote; with
// haltOnError, or when TeX gives up, the last good PDF stays. One worker, one
// engine at a time; about 9 runs per engine.
import { afterAll, describe, expect, it } from 'vitest';
import { parseLatexLog, sourceToPdf } from '@core/domain';
import type { CompilerPort, ToolResult } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { runCompile } from '../../../packages/application/src/features/compile/compile-loop';
import { ASSETS, files } from './support';
import { readSynctex } from './real-output';

const TIMEOUT = 600_000;
const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
const PREVIOUS = new TextEncoder().encode('%PDF-previous');

/** An undefined command on line 10, good text after it on line 12. */
const ERROR_ON_10 = [
  '\\documentclass{article}', // 1
  '\\begin{document}', // 2
  'Firstline before the error.', // 3
  '', // 4
  'More text.', // 5
  '', // 6
  'Still more.', // 7
  '', // 8
  'And more.', // 9
  'Here \\nosuchcommand{} it breaks.', // 10
  '', // 11
  'Textafter the error.', // 12
  '\\end{document}', // 13
  '',
].join('\n');

/** A page of good text, then an \input of a file the project does not have. */
const MISSING_INPUT = '\\documentclass{article}\n\\begin{document}\nA first page.\n\\clearpage\n\\input{chapters/missing}\nAfter.\n\\end{document}\n';

/** A page of good text, then 101 errors in one paragraph: TeX gives up at 100. */
const HUNDRED_ERRORS = `\\documentclass{article}\n\\begin{document}\nA first page.\n\\clearpage\n${'\\nosuch '.repeat(101)}\n\n\\end{document}\n`;

/** 1500 paragraphs with one error each: each paragraph starts TeX's count again. */
const MANY_ERRORS = `\\documentclass{article}\n\\begin{document}\n${Array.from({ length: 1500 }, (_, i) => `Paragraph ${i} \\nosuch{} text.\n`).join('\n')}\\end{document}\n`;
const MANY_FIRST_LINE = 3; // paragraph i is on line 3 + 2i

const MISSING_IMAGE = '\\documentclass{article}\n\\usepackage{graphicx}\n\\begin{document}\nBefore.\n\n\\includegraphics{figures/nofile.png}\n\nTextafter the image.\n\\end{document}\n';

let compiler: CompilerPort | null = null;
afterAll(() => compiler?.dispose());

/** The real compiler, recording every result. */
function recording(): { port: CompilerPort; results: ToolResult[] } {
  compiler ??= createBusytexCompiler({ assetsBaseUrl: ASSETS });
  const c = compiler;
  const results: ToolResult[] = [];
  return {
    results,
    port: {
      warmUp: (p) => c.warmUp(p),
      run: async (req) => {
        const r = await c.run(req);
        results.push(r);
        return r;
      },
      dispose: () => {},
    },
  };
}

async function compile(engine: (typeof ENGINES)[number], main: string, haltOnError = false) {
  const { port, results } = recording();
  const out = await runCompile({
    compiler: port,
    engine,
    mainFile: 'main.tex',
    sources: files({ 'main.tex': main }),
    aux: new Map(),
    prefetch: [],
    plan: undefined,
    previousPdf: PREVIOUS,
    previousSynctex: null,
    options: { haltOnError, draft: false },
    onPass: () => {},
    signal: new AbortController().signal,
  });
  if (!out) throw new Error('cancelled');
  return { state: out.state, results, last: results.at(-1) as ToolResult };
}

const isPdf = (b: Uint8Array | null): boolean => b !== null && new TextDecoder().decode(b.subarray(0, 5)) === '%PDF-' && b !== PREVIOUS;

describe('errors on the real engine', () => {
  for (const engine of ENGINES) {
    describe(engine, () => {
      it(
        'by default goes on past an error on line 10: shows the PDF with the text after it, its SyncTeX data, and the error with its line',
        async () => {
          const { state, last } = await compile(engine, ERROR_ON_10);
          expect(last.exitCode).not.toBe(0);
          expect(state.outcome).toBe('latex-error');
          expect(isPdf(state.pdf), last.log).toBe(true);
          expect(state.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', file: 'main.tex', line: 10 }));
          const st = readSynctex(last.outputs);
          expect(sourceToPdf(st.index, st.engineName('main.tex'), 12).length).toBeGreaterThan(0);
          expect(state.synctex).toBe(last.outputs.get('main.synctex.gz'));
        },
        TIMEOUT,
      );

      it(
        'with haltOnError stops at the error on line 10, writes no PDF, and the last good PDF stays',
        async () => {
          const { state, results } = await compile(engine, ERROR_ON_10, true);
          expect(results).toHaveLength(1);
          expect(results[0]?.outputs.has('main.pdf')).toBe(false);
          expect(state.outcome).toBe('latex-error');
          expect(state.pdf).toBe(PREVIOUS);
          expect(state.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', file: 'main.tex', line: 10 }));
        },
        TIMEOUT,
      );

      it(
        'by default stops at a missing \\input file (an emergency stop): the last good PDF stays',
        async () => {
          const { state, last, results } = await compile(engine, MISSING_INPUT);
          expect(results).toHaveLength(1);
          expect(last.log).toMatch(/! Emergency stop|job aborted/);
          expect(state.pdf).toBe(PREVIOUS);
          // The error is listed in main.tex. Its line is lost: the domain's log parser does not find
          // the `l.5` context printed after "! Emergency stop." (reported; packages/domain is not this task's).
          expect(state.diagnostics).toContainEqual(
            expect.objectContaining({ severity: 'error', file: 'main.tex', message: "LaTeX Error: File `chapters/missing.tex' not found." }),
          );
        },
        TIMEOUT,
      );

      it(
        "by default stops at TeX's limit of 100 errors in a paragraph: the last good PDF stays",
        async () => {
          const { state, last } = await compile(engine, HUNDRED_ERRORS);
          expect(last.log).toContain('(That makes 100 errors; please try again.)');
          expect(state.pdf).toBe(PREVIOUS);
          expect(state.diagnostics.filter((d) => d.severity === 'error').length).toBeGreaterThanOrEqual(100);
        },
        TIMEOUT,
      );

      it(
        'by default goes on past 1500 errors, one per paragraph, and lists every one with its line in bounded time',
        async () => {
          const { state, last } = await compile(engine, MANY_ERRORS);
          expect(isPdf(state.pdf), last.log.slice(-2000)).toBe(true);
          const t0 = performance.now();
          const errors = parseLatexLog(last.log, 'main.tex').filter((d) => d.severity === 'error');
          const ms = performance.now() - t0;
          expect(errors).toHaveLength(1500);
          expect(errors.map((d) => d.line)).toEqual(Array.from({ length: 1500 }, (_, i) => MANY_FIRST_LINE + 2 * i));
          expect(ms).toBeLessThan(2000);
          console.info(`${engine}: 1500 errors, log ${last.log.length} bytes, parsed in ${ms.toFixed(1)} ms`);
        },
        TIMEOUT,
      );

      it(
        engine === 'xelatex'
          ? 'by default lists a missing image; xdvipdfmx refuses to make the PDF, so no broken PDF is returned and the last good one stays'
          : 'by default goes on past a missing image: the PDF shows the text after it, the error is listed',
        async () => {
          const { state, last } = await compile(engine, MISSING_IMAGE);
          expect(state.outcome).toBe('latex-error');
          expect(state.diagnostics).toContainEqual(expect.objectContaining({ severity: 'error', file: 'main.tex', line: 6 }));
          if (engine === 'xelatex') {
            expect(last.log).toContain('xdvipdfmx:fatal');
            expect(last.outputs.has('main.pdf')).toBe(false);
            expect(state.pdf).toBe(PREVIOUS);
            return;
          }
          expect(isPdf(state.pdf), last.log.slice(-3000)).toBe(true);
          const st = readSynctex(last.outputs);
          expect(sourceToPdf(st.index, st.engineName('main.tex'), 8).length).toBeGreaterThan(0);
        },
        TIMEOUT,
      );
    });
  }
});
