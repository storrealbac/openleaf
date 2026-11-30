// Captures real SyncTeX data through this adapter into the domain's SyncTeX
// fixtures (packages/domain/src/synctex.real.test-data.ts), so the parser is
// tested against what the three engines write, not against hand-written data.
//   pnpm --filter @lib/compiler-busytex exec vitest run --config scripts/gen.config.ts capture-synctex
// (with TEX_ASSETS_DIR pointing at a built asset site). One engine pass per
// engine from a clean state. The PDFs go to build/synctex-capture/ (not
// tracked): the expected answers of the domain's tests come from their text
// positions, read with pdf.js (see the header of the fixture file).
import { it } from 'vitest';
import { commands } from 'vitest/browser';
import type { TexAssetManifest } from '../src/index';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from '../test/support';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

/** A paragraph long enough to run over a page break of the small page below, on one source line. */
const LONG = Array.from({ length: 34 }, (_, i) => `Longline${i + 1} keeps going across the page.`).join(' ');

/**
 * The fixture project. Small pages (12 cm by 10 cm) keep the data small. Line
 * numbers are what the domain's tests ask about; keep them in step.
 */
export const SYNCTEX_PROJECT: Record<string, string> = {
  'main.tex': [
    '\\documentclass{article}', // 1
    '\\usepackage[paperwidth=12cm,paperheight=10cm,margin=1.5cm]{geometry}', // 2
    '\\pagestyle{empty}', // 3
    '\\begin{document}', // 4
    'Alphastart opening words of the main file.', // 5: first text, top of page 1
    '', // 6: blank
    '% a comment line', // 7: comment
    '\\section', // 8: a heading command whose argument is on the next line
    '{Methods}', // 9
    '\\input{chapters/one}', // 10: one -> two -> deep/three
    'Betaafter the inputs.', // 11
    '\\begin{equation}', // 12
    '  E = mc^2', // 13: display math
    '\\end{equation}', // 14
    '\\clearpage', // 15
    '\\begin{table}[h]', // 16
    '\\centering', // 17
    '\\begin{tabular}{ll}', // 18
    'Tablecell & Othercell \\\\', // 19: a table row
    '\\end{tabular}', // 20
    '\\caption{Tablecaption here}', // 21
    '\\end{table}', // 22
    '\\begin{figure}[h]', // 23
    '\\centering', // 24
    '\\rule{2cm}{1cm}', // 25: the figure's box
    '\\caption{Figurecaption here}', // 26
    '\\end{figure}', // 27
    '\\vspace*{\\fill}', // 28
    'Zulubottom marker at the foot of the page.', // 29: last text of page 2, near its bottom
    '\\clearpage', // 30
    LONG, // 31: one source line over pages 3 and 4
    '', // 32
    'Omegaclosing words.', // 33
    '\\end{document}', // 34
    '',
  ].join('\n'),
  'chapters/one.tex': ['Gammaone text of level one.', '\\input{chapters/two}', ''].join('\n'),
  'chapters/two.tex': ['Deltatwo text of level two.', '\\input{chapters/deep/three}', ''].join('\n'),
  'chapters/deep/three.tex': ['% level three', 'Epsilonthree deepest text of level three.', ''].join('\n'),
};

async function gunzip(bytes: Uint8Array): Promise<string> {
  const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

it('captures the SyncTeX data and the PDF of the fixture project on each engine', async () => {
  const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
  const data: Record<string, string> = {};
  const compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
  try {
    for (const engine of ENGINES) {
      const r = await compiler.run({ tool: engine, mainFile: 'main.tex', files: files(SYNCTEX_PROJECT) });
      if (r.exitCode !== 0) throw new Error(`${engine} failed:\n${r.log}`);
      const gz = r.outputs.get('main.synctex.gz');
      const pdf = r.outputs.get('main.pdf');
      if (!gz || !pdf) throw new Error(`${engine} wrote no SyncTeX data or no PDF: ${[...r.outputs.keys()].join(', ')}`);
      data[engine] = await gunzip(gz);
      await commands.writeFile(`build/synctex-capture/${engine}.pdf`, base64(pdf), 'base64');
    }
  } finally {
    compiler.dispose();
  }
  const out = [
    '// Real SyncTeX data, captured through libs/compiler-busytex by its scripts/capture-synctex.gen.ts',
    `// (TeX assets ${manifest.version}). Generated: do not edit; rerun the generator. One engine pass`,
    '// per engine, no aux files, uncompressed.',
    `export const SYNCTEX_PROJECT: Readonly<Record<string, string>> = ${JSON.stringify(SYNCTEX_PROJECT, null, 2)};`,
    '',
    'export const REAL_SYNCTEX: Readonly<Record<string, string>> = {',
    ...Object.entries(data).map(([engine, text]) => `  ${engine}: ${JSON.stringify(text)},`),
    '};',
    '',
  ].join('\n');
  await commands.writeFile('../../packages/domain/src/synctex.real.test-data.ts', out);
}, 900_000);

/**
 * \input files that begin or end inside a paragraph of the file that inputs
 * them: TeX breaks the paragraph into lines, and tags the line boxes, back in
 * the outer file. Line numbers are what the domain's tests ask about.
 */
export const SYNCTEX_INPUTS_PROJECT: Record<string, string> = {
  'main.tex': [
    '\\documentclass{article}', // 1
    '\\begin{document}', // 2
    'Alphamain opening words.', // 3
    '', // 4
    '\\input{chapters/one}', // 5: one -> deep/two, whose paragraph ends back here
    '', // 6
    'Betamain before \\input{chapters/inline} Zetamain after on the same line.', // 7: an \input in the middle of a line
    '', // 8
    'Etamain words then', // 9
    '\\input{chapters/inline2}', // 10
    'Thetamain words right after the input in the same paragraph.', // 11
    '', // 12
    '\\end{document}', // 13
    '',
  ].join('\n'),
  'chapters/one.tex': ['Deltaone text of chapter one.', '', '\\input{chapters/deep/two}', ''].join('\n'),
  // No blank line at its end: its paragraph is broken into lines in the files that input it.
  'chapters/deep/two.tex': ['% a comment', 'Epsilondeep text two levels down.', ''].join('\n'),
  'chapters/inline.tex': 'Iotainline words',
  'chapters/inline2.tex': ['Kappainline second words.', ''].join('\n'),
};

it('captures the SyncTeX data and the PDF of the \\input-in-a-paragraph project on each engine', async () => {
  const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
  const data: Record<string, string> = {};
  const compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
  try {
    for (const engine of ENGINES) {
      const r = await compiler.run({ tool: engine, mainFile: 'main.tex', files: files(SYNCTEX_INPUTS_PROJECT) });
      if (r.exitCode !== 0) throw new Error(`${engine} failed:\n${r.log}`);
      const gz = r.outputs.get('main.synctex.gz');
      const pdf = r.outputs.get('main.pdf');
      if (!gz || !pdf) throw new Error(`${engine} wrote no SyncTeX data or no PDF`);
      data[engine] = await gunzip(gz);
      await commands.writeFile(`build/synctex-capture/inputs-${engine}.pdf`, base64(pdf), 'base64');
    }
  } finally {
    compiler.dispose();
  }
  const out = [
    '// Real SyncTeX data, captured through libs/compiler-busytex by its scripts/capture-synctex.gen.ts',
    `// (TeX assets ${manifest.version}). Generated: do not edit; rerun the generator. One engine pass`,
    '// per engine, no aux files, uncompressed.',
    `export const SYNCTEX_INPUTS_PROJECT: Readonly<Record<string, string>> = ${JSON.stringify(SYNCTEX_INPUTS_PROJECT, null, 2)};`,
    '',
    'export const REAL_INPUTS_SYNCTEX: Readonly<Record<string, string>> = {',
    ...Object.entries(data).map(([engine, text]) => `  ${engine}: ${JSON.stringify(text)},`),
    '};',
    '',
  ].join('\n');
  await commands.writeFile('../../packages/domain/src/synctex-inputs.real.test-data.ts', out);
}, 900_000);
