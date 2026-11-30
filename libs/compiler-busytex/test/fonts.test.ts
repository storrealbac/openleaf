// Fonts on the small core bundle: XeLaTeX's default font (fetched from the tree
// under an extension-less name), and OpenType fonts loaded by family name on
// XeLaTeX (fontconfig index in the core) and LuaLaTeX (luaotfload's name
// database in the core). One compiler for the file, as the app has.
import { afterAll, describe, expect, it } from 'vitest';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files, pdfFontNames } from './support';

const TIMEOUT = 180_000;
const HELLO = '\\documentclass{article}\n\\begin{document}\nHello, world.\n\\end{document}\n';
const BY_NAME =
  '\\documentclass{article}\n\\usepackage{fontspec}\n\\setmainfont{Libertinus Serif}\n\\begin{document}\nFont by family name.\n\\end{document}\n';

const compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
afterAll(() => compiler.dispose());

describe('fonts', () => {
  it(
    'XeLaTeX hello world with the default font (Latin Modern, fetched from the tree) gives a PDF',
    async () => {
      const r = await compiler.run({ tool: 'xelatex', mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
      expect(r.exitCode, r.log).toBe(0);
      const pdf = r.outputs.get('main.pdf');
      expect(pdf).toBeInstanceOf(Uint8Array);
      expect(await pdfFontNames(pdf ?? new Uint8Array())).toContain('LMRoman10-Regular');
      // A second run in the same worker finds the font again.
      const again = await compiler.run({ tool: 'xelatex', mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
      expect(again.exitCode, again.log).toBe(0);
    },
    TIMEOUT,
  );

  // LuaTeX names a TFM font after the file it was read from; a fetched file saved
  // as `3_cmr10` gave "font 3_cmr10 at 600 not found" and no PDF.
  for (const tool of ['pdflatex', 'xelatex', 'lualatex'] as const) {
    it(
      `${tool} typesets math in Computer Modern (TFM fonts fetched from the tree)`,
      async () => {
        const math = '\\documentclass{article}\n\\begin{document}\nEnergy $E = mc^2$ and $\\sum_{i=1}^n x_i$.\n\\end{document}\n';
        const r = await compiler.run({ tool, mainFile: 'main.tex', files: files({ 'main.tex': math }) });
        expect(r.exitCode, r.log).toBe(0);
        const fonts = await pdfFontNames(r.outputs.get('main.pdf') ?? new Uint8Array());
        expect(fonts.some((f) => /^CMMI10$/i.test(f)), fonts.join(', ')).toBe(true);
      },
      TIMEOUT,
    );
  }

  for (const tool of ['xelatex', 'lualatex'] as const) {
    it(
      `${tool} loads a font by family name (\\setmainfont{Libertinus Serif})`,
      async () => {
        const r = await compiler.run({ tool, mainFile: 'main.tex', files: files({ 'main.tex': BY_NAME }) });
        expect(r.exitCode, r.log).toBe(0);
        const pdf = r.outputs.get('main.pdf');
        expect(pdf).toBeInstanceOf(Uint8Array);
        expect(await pdfFontNames(pdf ?? new Uint8Array())).toContain('LibertinusSerif-Regular');
      },
      TIMEOUT,
    );
  }
});
