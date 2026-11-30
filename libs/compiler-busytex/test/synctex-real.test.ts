// The engine's own SyncTeX data and PDF, read as the app reads them: the
// archive adapter's gunzip, pdfPageHeights with its inflate, parseSynctex,
// sourceToPdf and pdfToSource, and the session's projectPaths. One engine at a
// time on one worker; about 2 runs per engine.
import { afterAll, describe, expect, it } from 'vitest';
import { pdfToSource, sourceToPdf, type PdfBox } from '@core/domain';
import type { CompilerPort, ToolResult } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from './support';
import { readSynctex } from './real-output';

const TIMEOUT = 300_000;
const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

const PROJECT = {
  'main.tex': [
    '\\documentclass{article}', // 1
    '\\begin{document}', // 2
    'Alphamain opening words.', // 3
    '', // 4
    '\\input{chapters/one}', // 5
    '', // 6
    'Betamain after the input.', // 7
    '\\clearpage', // 8
    'Gammamain on page two.', // 9
    '\\end{document}', // 10
    '',
  ].join('\n'),
  // Each text its own paragraph, so a click in one never lands on a neighbour on the same line.
  'chapters/one.tex': ['Deltaone text of chapter one.', '', '\\input{chapters/deep/two}', ''].join('\n'),
  'chapters/deep/two.tex': ['% a comment', 'Epsilondeep text two levels down.', '', ''].join('\n'),
};

let compiler: CompilerPort | null = null;
afterAll(() => compiler?.dispose());

function center(box: PdfBox): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

describe('SyncTeX data from the real engine', () => {
  for (const engine of ENGINES) {
    it(
      `${engine}: gunzip, page heights, parse, both directions, paths mapped to project files; draft mode leaves it unchanged`,
      async () => {
        compiler ??= createBusytexCompiler({ assetsBaseUrl: ASSETS });
        const run = (draft: boolean): Promise<ToolResult> =>
          (compiler as CompilerPort).run({ tool: engine, mainFile: 'main.tex', files: files(PROJECT), options: { draft } });
        const result = await run(false);
        expect(result.exitCode, result.log).toBe(0);
        const st = readSynctex(result.outputs);

        // Two A4 pages (this TeX Live's default paper), from the PDF itself.
        expect(st.index.pages).toBe(2);
        expect(st.heights).toEqual([841.89, 841.89]);

        // Every project file maps back; the tree's files (the class, its .clo) map to nothing. The
        // engine also lists main.aux, under the project root: it maps to a path the project has no
        // text file for, which the session's locate answers with nothing (its hasText check).
        const mapped = [...st.paths.values()].filter((p): p is string => p !== null).sort();
        expect(mapped, JSON.stringify([...st.paths])).toEqual(['chapters/deep/two.tex', 'chapters/one.tex', 'main.aux', 'main.tex']);
        for (const [name, path] of st.paths) if (path === null) expect(name, name).not.toMatch(/project_dir/);

        const places: [string, number, number][] = [
          ['main.tex', 3, 1],
          ['chapters/one.tex', 1, 1],
          ['chapters/deep/two.tex', 2, 1],
          ['main.tex', 7, 1],
          ['main.tex', 9, 2],
        ];
        const tops: number[] = [];
        for (const [path, line, page] of places) {
          const boxes = sourceToPdf(st.index, st.engineName(path), line);
          expect(boxes.length, `${path}:${line}`).toBeGreaterThan(0);
          const box = boxes[0] as PdfBox;
          expect(box.page, `${path}:${line}`).toBe(page);
          expect(box.x).toBeGreaterThan(0);
          expect(box.x + box.width).toBeLessThan(595.28);
          expect(box.y).toBeGreaterThan(0);
          expect(box.y + box.height).toBeLessThan(841.89);
          if (page === 1) tops.push(box.y);
          // And back: the middle of the box is that line of that file.
          const { x, y } = center(box);
          const back = pdfToSource(st.index, box.page, x, y);
          expect(back, `${path}:${line} back`).not.toBeNull();
          expect(st.paths.get(back?.file ?? ''), JSON.stringify({ box, back, boxes })).toBe(path);
          expect(back?.line).toBe(line);
        }
        // Origin at the bottom left: text further down the page has a smaller y.
        expect(tops).toEqual([...tops].sort((a, b) => b - a));

        // Draft mode, on a document that never loads graphicx: the same job name, outputs and SyncTeX data.
        const draft = await run(true);
        expect(draft.exitCode, draft.log).toBe(0);
        expect([...draft.outputs.keys()].sort()).toEqual([...result.outputs.keys()].sort());
        expect(readSynctex(draft.outputs).text).toBe(st.text);
      },
      TIMEOUT,
    );
  }

  // Known gap in the domain's pdfToSource (reported, not fixed here: packages/domain is not this
  // task's): when an \input file ends inside a paragraph, TeX breaks that paragraph into lines
  // back in the file that did the \input, and tags the line's box there. The box's inner records
  // still say the \input file, which is where synctex(1) answers; pdfToSource answers with the
  // outer file (here chapters/one.tex, line 3, the line after the \input). Expected to fail until
  // the domain prefers the inner records.
  it.fails(
    'pdflatex: a click on text at the end of an \\input file whose paragraph ends in the parent maps to the \\input file',
    async () => {
      compiler ??= createBusytexCompiler({ assetsBaseUrl: ASSETS });
      const project = { ...PROJECT, 'chapters/deep/two.tex': ['% a comment', 'Epsilondeep text two levels down.', ''].join('\n') };
      const result = await compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: files(project) });
      const st = readSynctex(result.outputs);
      const [box] = sourceToPdf(st.index, st.engineName('chapters/deep/two.tex'), 2);
      if (!box) throw new Error('setup: no box for chapters/deep/two.tex:2');
      const { x, y } = center(box);
      expect(st.paths.get(pdfToSource(st.index, box.page, x, y)?.file ?? '')).toBe('chapters/deep/two.tex');
    },
    TIMEOUT,
  );
});
