import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineKind } from '@core/domain';
import type { CompilerPort, ToolResult } from '../compiler-port';
import { text, utf8 } from '../../../shared/testing/contracts/helpers';

export interface CompilerContractOptions {
  /** Per-test timeout. Default 180 s, enough for a real engine's first download. */
  timeoutMs?: number;
  /** Engines to check. Default all three. */
  engines?: readonly EngineKind[];
}

const HELLO = '\\documentclass{article}\n\\begin{document}\nHello, world.\n\\end{document}\n';
/** The undefined command is on line 3. */
const BROKEN = '\\documentclass{article}\n\\begin{document}\n\\undefinedcommandxyz\n\\end{document}\n';
const WITH_INPUT =
  '\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n';
const BIB = '@book{knuth,\n  author = {Donald E. Knuth},\n  title = {The {\\TeX}book},\n  publisher = {Addison-Wesley},\n  year = {1984}\n}\n';
const WITH_BIBTEX =
  '\\documentclass{article}\n\\begin{document}\nSee \\cite{knuth}.\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n';
const WITH_BIBLATEX =
  '\\documentclass{article}\n\\usepackage[backend=biber]{biblatex}\n\\addbibresource{refs.bib}\n\\begin{document}\nSee \\cite{knuth}.\n\\printbibliography\n\\end{document}\n';

function files(entries: Record<string, string>): Map<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([path, body]) => [path, utf8(body)]));
}

/** Sources plus everything the previous run wrote, as the compile loop passes them on. */
function carry(sources: ReadonlyMap<string, Uint8Array>, previous: ToolResult): Map<string, Uint8Array> {
  return new Map([...sources, ...previous.outputs]);
}

function expectWellFormed(result: ToolResult): void {
  expect(typeof result.exitCode).toBe('number');
  expect(typeof result.log).toBe('string');
  expect(result.outputs).toBeInstanceOf(Map);
  for (const [path, bytes] of result.outputs) {
    expect(typeof path).toBe('string');
    expect(bytes).toBeInstanceOf(Uint8Array);
  }
  expect(Array.isArray(result.fetchedTexFiles)).toBe(true);
  for (const f of result.fetchedTexFiles) expect(typeof f).toBe('string');
  expect(Number.isInteger(result.treeFetches)).toBe(true);
  expect(result.treeFetches).toBeGreaterThanOrEqual(0);
  expect(result.ms).toBeGreaterThanOrEqual(0);
}

function expectPdf(result: ToolResult, path = 'main.pdf'): void {
  const pdf = result.outputs.get(path);
  expect(pdf, `${path} in outputs`).toBeInstanceOf(Uint8Array);
  expect(text((pdf ?? new Uint8Array()).subarray(0, 4))).toBe('%PDF');
}

/**
 * Registers the CompilerPort contract. Every CompilerPort adapter must pass it.
 * `factory` is called once; all tests share that compiler, as the app does, so
 * the suite also checks that a failed run leaves the compiler usable.
 */
export function compilerContract(
  factory: () => CompilerPort | Promise<CompilerPort>,
  options: CompilerContractOptions = {},
): void {
  const timeout = options.timeoutMs ?? 180_000;
  const engines = options.engines ?? (['pdflatex', 'xelatex', 'lualatex'] as const);

  describe('CompilerPort contract', () => {
    let compiler: CompilerPort;

    beforeAll(async () => {
      compiler = await factory();
    }, timeout);

    afterAll(() => {
      compiler?.dispose();
    });

    it(
      'warms up, reporting sane download progress',
      async () => {
        const progress: { loadedBytes: number; totalBytes: number | null }[] = [];
        await compiler.warmUp((p) => progress.push(p));
        let last = 0;
        for (const p of progress) {
          expect(p.loadedBytes).toBeGreaterThanOrEqual(last);
          if (p.totalBytes !== null) expect(p.loadedBytes).toBeLessThanOrEqual(p.totalBytes);
          last = p.loadedBytes;
        }
        // A second warmUp is harmless.
        await compiler.warmUp();
      },
      timeout,
    );

    for (const engine of engines) {
      it(
        `compiles hello world with ${engine} to a PDF, without echoing unchanged sources`,
        async () => {
          const result = await compiler.run({ tool: engine, mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
          expectWellFormed(result);
          expect(result.exitCode, result.log).toBe(0);
          expectPdf(result);
          expect(result.outputs.has('main.aux')).toBe(true);
          expect(result.outputs.has('main.tex')).toBe(false);
          expect(result.log.length).toBeGreaterThan(0);
        },
        timeout,
      );
    }

    it(
      'reads \\input files from subfolders',
      async () => {
        const result = await compiler.run({
          tool: 'pdflatex',
          mainFile: 'main.tex',
          files: files({ 'main.tex': WITH_INPUT, 'sections/intro.tex': 'An introduction.\n' }),
        });
        expect(result.exitCode, result.log).toBe(0);
        expectPdf(result);
      },
      timeout,
    );

    it(
      'compiles a main file that is not called main.tex',
      async () => {
        const result = await compiler.run({ tool: 'pdflatex', mainFile: 'thesis.tex', files: files({ 'thesis.tex': HELLO }) });
        expect(result.exitCode, result.log).toBe(0);
        expectPdf(result, 'thesis.pdf');
      },
      timeout,
    );

    it(
      'reports a LaTeX error with its line, then compiles a good document on the same compiler',
      async () => {
        const bad = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': BROKEN }) });
        expectWellFormed(bad);
        expect(bad.exitCode).not.toBe(0);
        expect(bad.log).toContain('Undefined control sequence');
        expect(bad.log).toContain('l.3');

        const good = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
        expect(good.exitCode, good.log).toBe(0);
        expectPdf(good);
      },
      timeout,
    );

    it(
      'runs bibtex after pdfLaTeX and produces a .bbl with the cited entry',
      async () => {
        const sources = files({ 'main.tex': WITH_BIBTEX, 'refs.bib': BIB });
        const first = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: sources });
        expect(first.exitCode, first.log).toBe(0);
        const aux = first.outputs.get('main.aux');
        expect(aux).toBeDefined();
        expect(text(aux ?? new Uint8Array())).toContain('\\bibdata{refs}');

        const bib = await compiler.run({ tool: 'bibtex', mainFile: 'main.tex', files: carry(sources, first) });
        expectWellFormed(bib);
        expect(bib.exitCode, bib.log).toBe(0);
        const bbl = bib.outputs.get('main.bbl');
        expect(bbl).toBeDefined();
        expect(text(bbl ?? new Uint8Array())).toContain('knuth');
      },
      timeout,
    );

    it(
      'runs biber after a biblatex document and produces a .bbl with the cited entry',
      async () => {
        const sources = files({ 'main.tex': WITH_BIBLATEX, 'refs.bib': BIB });
        const first = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: sources });
        expect(first.exitCode, first.log).toBe(0);
        expect(first.outputs.has('main.bcf')).toBe(true);

        const biber = await compiler.run({ tool: 'biber', mainFile: 'main.tex', files: carry(sources, first) });
        expectWellFormed(biber);
        expect(biber.exitCode, biber.log).toBe(0);
        const bbl = biber.outputs.get('main.bbl');
        expect(bbl).toBeDefined();
        expect(text(bbl ?? new Uint8Array())).toContain('knuth');

        const second = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: carry(carry(sources, first), biber) });
        expect(second.exitCode, second.log).toBe(0);
        expectPdf(second);
      },
      timeout,
    );
  });
}
