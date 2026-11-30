// Captures real engine logs through this adapter into the domain's log-parser
// fixtures (packages/domain/src/log-fixtures.real.test-data.ts), so the parser
// is tested against what the engine writes, not against hand-written logs.
//   pnpm --filter @lib/compiler-busytex capture-logs
// Each case is one engine pass from a clean state (no aux files), like a first
// compile. The line numbers each case puts its problem on are in LOG_CASES.
import { it } from 'vitest';
import { commands } from 'vitest/browser';
import type { TexAssetManifest } from '../src/index';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from '../test/support';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
const LONG = `chapters/${'a'.repeat(60)}-introduction.tex`;

/** name -> project files; main.tex is the main file. Comments give the line of the problem. */
const CASES: Record<string, Record<string, string>> = {
  // \nosuchcommand on line 4 of main.tex.
  'undefined-main': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nHello.\n\\nosuchcommand\n\\end{document}\n',
  },
  // \nosuchcommand on line 2 of sections/intro.tex, \input on line 3 of main.tex.
  'undefined-input': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\nAfter.\n\\end{document}\n',
    'sections/intro.tex': 'An introduction.\n\\nosuchcommand\nMore text.\n',
  },
  // \usepackage{nosuchpackage} on line 2.
  'missing-package': {
    'main.tex': '\\documentclass{article}\n\\usepackage{nosuchpackage}\n\\begin{document}\nHello.\n\\end{document}\n',
  },
  // \input{chapters/missing} on line 5 of main.tex: an emergency stop, its l.5 after "! Emergency stop.".
  'missing-input': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nA first page.\n\\clearpage\n\\input{chapters/missing}\nAfter.\n\\end{document}\n',
  },
  // \ref{sec:nowhere} on line 4.
  'undefined-reference': {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nHello.\nSee section~\\ref{sec:nowhere}.\n\\end{document}\n',
  },
  // A word in a 1 cm paragraph on line 4, in typewriter type so no engine hyphenates it.
  'overfull-box': {
    'main.tex':
      '\\documentclass{article}\n\\begin{document}\n\\parbox{1cm}{%\n\\texttt{Supercalifragilisticexpialidocious}}\n\\end{document}\n',
  },
  // A multi-line package warning: math in a section title, line 4, read by hyperref.
  'package-warning': {
    'main.tex': '\\documentclass{article}\n\\usepackage{hyperref}\n\\begin{document}\n\\section{Energy $E=mc^2$}\n\\end{document}\n',
  },
  // A file whose path is longer than a log line: \nosuchcommand on its line 2.
  'long-path': {
    'main.tex': `\\documentclass{article}\n\\begin{document}\n\\input{${LONG}}\n\\end{document}\n`,
    [LONG]: 'Text.\n\\nosuchcommand\n',
  },
};

it('captures one log per case and engine', async () => {
  const manifest = (await (await fetch(`${ASSETS}manifest.json`)).json()) as TexAssetManifest;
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
    '// Real engine logs, captured through libs/compiler-busytex by its scripts/capture-logs.gen.ts',
    `// (TeX assets ${manifest.version}). Generated: do not edit; rerun`,
    '// `pnpm --filter @lib/compiler-busytex capture-logs`. One engine pass per case, no aux files.',
    `export const REAL_LONG_PATH = ${JSON.stringify(LONG)};`,
    '',
    'export const REAL_LOGS: Readonly<Record<string, string>> = {',
    body,
    '};',
    '',
  ].join('\n');
  await commands.writeFile('../../packages/domain/src/log-fixtures.real.test-data.ts', out);
}, 900_000);
