import { it } from 'vitest';
import { commands } from 'vitest/browser';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from '../test/support';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
const LONG = `chapters/${'a'.repeat(60)}-introduction.tex`;

const CASES: Record<string, Record<string, string>> = {
  'undefined-main': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nHello.\n\\nosuchcommand\n\\end{document}\n',
  },
  'undefined-input': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\nAfter.\n\\end{document}\n',
    'sections/intro.tex': 'An introduction.\n\\nosuchcommand\nMore text.\n',
  },
  'missing-package': {
    'main.tex': '\\documentclass{article}\n\\usepackage{nosuchpackage}\n\\begin{document}\nHello.\n\\end{document}\n',
  },
  'missing-input': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nA first page.\n\\clearpage\n\\input{chapters/missing}\nAfter.\n\\end{document}\n',
  },
  'undefined-reference': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nHello.\nSee section~\\ref{sec:nowhere}.\n\\end{document}\n',
  },
  'overfull-box': {
    'main.tex':
      '\\documentclass{article}\n\\begin{document}\n\\parbox{1cm}{%\n\\texttt{Supercalifragilisticexpialidocious}}\n\\end{document}\n',
  },
  'package-warning': {
    'main.tex': '\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n\\section{Energy $E=mc^2$}\n\\end{document}\n',
  },
  'long-path': {
    'main.tex': `\\documentclass{article}\n\\begin{document}\n\\input{${LONG}}\n\\end{document}\n`,
    [LONG]: 'Text.\n\\nosuchcommand\n',
  },
};

it('captures one log per case and engine', async () => {
  const logs: Record<string, string> = {};
  const compiler = createBusytexCompiler({ assetsBaseUrl: ASSETS });
  try {
    for (const engine of ENGINES) {
      for (const [name, project] of Object.entries(CASES)) {
        const r = await compiler.run({ tool: engine, mainFile: 'main.tex', files: files(project) });
        logs[`${engine}/${name}`] = r.log;
      }
    }
  } finally {
    compiler.dispose();
  }
  const body = Object.entries(logs)
    .map(([key, log]) => `  ${JSON.stringify(key)}:\n    ${JSON.stringify(log)},`)
    .join('\n');
  const out = [
    `export const REAL_LONG_PATH = ${JSON.stringify(LONG)};`,
    '',
    'export const REAL_LOGS: Readonly<Record<string, string>> = {',
    body,
    '};',
    '',
  ].join('\n');
  await commands.writeFile('../../packages/domain/src/log-fixtures.real.test-data.ts', out);
}, 900_000);
