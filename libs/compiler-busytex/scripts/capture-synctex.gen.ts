import { it } from 'vitest';
import { commands } from 'vitest/browser';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from '../test/support';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

const LONG = Array.from({ length: 34 }, (_, i) => `Longline${i + 1} keeps going across the page.`).join(' ');

export const SYNCTEX_PROJECT: Record<string, string> = {
  'main.tex': [
    '\\documentclass{article}',
    '\\usepackage[paperwidth=12cm,paperheight=10cm,margin=1.5cm]{geometry}',
    '\\pagestyle{empty}',
    '\\begin{document}',
    'Alphastart opening words of the main file.',
    '',
    '% a comment line',
    '\\section',
    '{Methods}',
    '\\input{chapters/one}',
    'Betaafter the inputs.',
    '\\begin{equation}',
    '  E = mc^2',
    '\\end{equation}',
    '\\clearpage',
    '\\begin{table}[h]',
    '\\centering',
    '\\begin{tabular}{ll}',
    'Tablecell & Othercell \\\\',
    '\\end{tabular}',
    '\\caption{Tablecaption here}',
    '\\end{table}',
    '\\begin{figure}[h]',
    '\\centering',
    '\\rule{2cm}{1cm}',
    '\\caption{Figurecaption here}',
    '\\end{figure}',
    '\\vspace*{\\fill}',
    'Zulubottom marker at the foot of the page.',
    '\\clearpage',
    LONG,
    '',
    'Omegaclosing words.',
    '\\end{document}',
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
    `export const SYNCTEX_PROJECT: Readonly<Record<string, string>> = ${JSON.stringify(SYNCTEX_PROJECT, null, 2)};`,
    '',
    'export const REAL_SYNCTEX: Readonly<Record<string, string>> = {',
    ...Object.entries(data).map(([engine, text]) => `  ${engine}: ${JSON.stringify(text)},`),
    '};',
    '',
  ].join('\n');
  await commands.writeFile('../../packages/domain/src/synctex.real.test-data.ts', out);
}, 900_000);

export const SYNCTEX_INPUTS_PROJECT: Record<string, string> = {
  'main.tex': [
    '\\documentclass{article}',
    '\\begin{document}',
    'Alphamain opening words.',
    '',
    '\\input{chapters/one}',
    '',
    'Betamain before \\input{chapters/inline} Zetamain after on the same line.',
    '',
    'Etamain words then',
    '\\input{chapters/inline2}',
    'Thetamain words right after the input in the same paragraph.',
    '',
    '\\end{document}',
    '',
  ].join('\n'),
  'chapters/one.tex': ['Deltaone text of chapter one.', '', '\\input{chapters/deep/two}', ''].join('\n'),
  'chapters/deep/two.tex': ['% a comment', 'Epsilondeep text two levels down.', ''].join('\n'),
  'chapters/inline.tex': 'Iotainline words',
  'chapters/inline2.tex': ['Kappainline second words.', ''].join('\n'),
};

it('captures the SyncTeX data and the PDF of the \\input-in-a-paragraph project on each engine', async () => {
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
    `export const SYNCTEX_INPUTS_PROJECT: Readonly<Record<string, string>> = ${JSON.stringify(SYNCTEX_INPUTS_PROJECT, null, 2)};`,
    '',
    'export const REAL_INPUTS_SYNCTEX: Readonly<Record<string, string>> = {',
    ...Object.entries(data).map(([engine, text]) => `  ${engine}: ${JSON.stringify(text)},`),
    '};',
    '',
  ].join('\n');
  await commands.writeFile('../../packages/domain/src/synctex-inputs.real.test-data.ts', out);
}, 900_000);
