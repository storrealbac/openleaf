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
    '\\documentclass{article}',
    '\\begin{document}',
    'Alphamain opening words.',
    '',
    '\\input{chapters/one}',
    '',
    'Betamain after the input.',
    '\\clearpage',
    'Gammamain on page two.',
    '\\end{document}',
    '',
  ].join('\n'),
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

        expect(st.index.pages).toBe(2);
        expect(st.heights).toEqual([841.89, 841.89]);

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
          const { x, y } = center(box);
          const back = pdfToSource(st.index, box.page, x, y);
          expect(back, `${path}:${line} back`).not.toBeNull();
          expect(st.paths.get(back?.file ?? ''), JSON.stringify({ box, back, boxes })).toBe(path);
          expect(back?.line).toBe(line);
        }
        expect(tops).toEqual([...tops].sort((a, b) => b - a));

        const draft = await run(true);
        expect(draft.exitCode, draft.log).toBe(0);
        expect([...draft.outputs.keys()].sort()).toEqual([...result.outputs.keys()].sort());
        expect(readSynctex(draft.outputs).text).toBe(st.text);
      },
      TIMEOUT,
    );
  }

  it(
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
