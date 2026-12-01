import { afterAll, describe, expect, it } from 'vitest';
import type { CompilerPort, ToolResult } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from './support';

const TIMEOUT = 240_000;

const TEX = String.raw`\documentclass{article}
\usepackage[T1]{fontenc}
\usepackage[backend=biber,style=alphabetic]{biblatex}
\DeclareSourcemap{\maps[datatype=bibtex]{\map{\step[fieldset=note, fieldvalue={Grüße}]}}}
\addbibresource{refs.bib}
\begin{document}
\cite{macro}, \cite{acute}, \cite{literal}.
\printbibliography
\end{document}
`;
const BIB = String.raw`@book{macro, author = {Manuela J{\"u}rgens}, title = {Macro}, year = {2000}}
@book{acute, author = {Andr\'e Miede and Fran{\c c}ois {\ss}ler}, title = {Acute}, year = {2003}}
@book{literal, author = {Anna Müller}, title = {Literal}, year = {2001}}
`;

const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const carry = (a: ReadonlyMap<string, Uint8Array>, r: ToolResult): Map<string, Uint8Array> => new Map([...a, ...r.outputs]);

let compiler: CompilerPort | null = null;
afterAll(() => compiler?.dispose());

describe('biber', () => {
  it(
    'decodes LaTeX accent macros of a .bib file into composed characters (NFC), with the right labels',
    async () => {
      compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
      const sources = files({ 'main.tex': TEX, 'refs.bib': BIB });
      const first = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: sources });
      expect(first.exitCode, first.log).toBe(0);
      const biber = await compiler.run({ tool: 'biber', mainFile: 'main.tex', files: carry(sources, first) });
      expect(biber.exitCode, biber.log).toBe(0);
      const bbl = decode(biber.outputs.get('main.bbl') ?? new Uint8Array());

      expect(bbl).not.toMatch(/[\u0080-\u009fÂÃÌ]/);
      expect(bbl).toContain('family={Jürgens}');
      expect(bbl).toContain('given={André}');
      expect(bbl).toContain('family={Müller}');
      expect(bbl).toContain('{François}');
      expect(bbl).toContain('family={{ß}ler}');
      expect(bbl).toContain('\\field{labelalpha}{Jür00}');
      expect(bbl).toContain('\\field{note}{Grüße}');

      const second = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: carry(carry(sources, first), biber) });
      expect(second.exitCode, second.log).toBe(0);
    },
    TIMEOUT,
  );
});
