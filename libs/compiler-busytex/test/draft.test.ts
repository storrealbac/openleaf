// Draft mode on the real engine: images are not read into the PDF, their boxes
// stay, so the layout is the same and the compile is faster. One worker, one
// engine at a time; 1 run to make a PDF to include, then 3 per engine (a warm
// up, then a normal and a draft run, timed).
import { afterAll, describe, expect, it } from 'vitest';
import { sourceToPdf } from '@core/domain';
import type { CompilerPort, ToolResult } from '@core/application';
import { createBusytexCompiler } from '../src/index';
import { ASSETS, files } from './support';
import { pdfTexts, readSynctex, xobjects } from './real-output';

const TIMEOUT = 900_000;
const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;
const SIDE = 2000;

const MAIN = [
  '\\documentclass{article}', // 1
  '\\usepackage{graphicx}', // 2
  '\\usepackage{tikz}', // 3
  '\\begin{document}', // 4
  'Beforetext of the document.', // 5
  '', // 6
  '\\includegraphics[width=8cm]{figures/big.png}', // 7
  '', // 8
  '\\includegraphics[width=4cm]{figures/figure.pdf}', // 9
  '', // 10
  '\\tikz \\draw (0,0) -- (1,1);', // 11
  '', // 12
  'Aftertext of the document.', // 13
  '\\end{document}', // 14
  '',
].join('\n');

const HELLO = '\\documentclass{article}\n\\begin{document}\nA page to include.\n\\end{document}\n';

/** A PNG of random pixels with random alpha: it does not compress, and its alpha must be split out into a soft mask. */
async function noisePng(side: number): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(side, side);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  const image = ctx.createImageData(side, side);
  // getRandomValues fills at most 64 kB per call.
  for (let at = 0; at < image.data.length; at += 65536) crypto.getRandomValues(image.data.subarray(at, at + 65536));
  ctx.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

let compiler: CompilerPort | null = null;
afterAll(() => compiler?.dispose());
const c = (): CompilerPort => (compiler ??= createBusytexCompiler({ assetsBaseUrl: ASSETS }));

let project: Map<string, Uint8Array> | null = null;
async function projectFiles(): Promise<Map<string, Uint8Array>> {
  if (project) return project;
  const hello = await c().run({ tool: 'pdflatex', mainFile: 'main.tex', files: files({ 'main.tex': HELLO }) });
  const pdf = hello.outputs.get('main.pdf');
  if (!pdf) throw new Error(hello.log);
  project = files({ 'main.tex': MAIN });
  project.set('figures/big.png', await noisePng(SIDE));
  project.set('figures/figure.pdf', pdf);
  return project;
}

describe('draft mode on the real engine', () => {
  it(
    'pdflatex: holds when the class and graphicx are given `final`, and when a class loads graphicx itself (beamer)',
    async () => {
      const sources = new Map(await projectFiles());
      sources.set('main.tex', new TextEncoder().encode(MAIN.replace('\\documentclass{article}', '\\documentclass[final]{article}').replace('\\usepackage{graphicx}', '\\usepackage[final]{graphicx}')));
      const final = await c().run({ tool: 'pdflatex', mainFile: 'main.tex', files: sources, options: { draft: true } });
      expect(final.exitCode, final.log.slice(-3000)).toBe(0);
      expect(xobjects(final.outputs.get('main.pdf') as Uint8Array)).toEqual({ images: 0, forms: 0 });

      sources.set('main.tex', new TextEncoder().encode('\\documentclass{beamer}\n\\begin{document}\n\\begin{frame}\n\\includegraphics[width=4cm]{figures/big.png}\n\\end{frame}\n\\end{document}\n'));
      const beamer = await c().run({ tool: 'pdflatex', mainFile: 'main.tex', files: sources, options: { draft: true } });
      expect(beamer.exitCode, beamer.log.slice(-3000)).toBe(0);
      expect(xobjects(beamer.outputs.get('main.pdf') as Uint8Array).images).toBe(0);
    },
    TIMEOUT,
  );

  for (const engine of ENGINES) {
    it(
      `${engine}: no image read into the PDF, the same layout, job name and log paths, and faster`,
      async () => {
        const sources = await projectFiles();
        const run = (draft: boolean): Promise<ToolResult> => c().run({ tool: engine, mainFile: 'main.tex', files: sources, options: { draft } });
        // Warm up: the first run fetches graphicx, tikz and the fonts from the tree.
        await run(true);
        const normal = await run(false);
        const draft = await run(true);
        for (const r of [normal, draft]) {
          expect(r.exitCode, r.log.slice(-3000)).toBe(0);
          expect([...r.outputs.keys()].filter((k) => k.startsWith('texput'))).toEqual([]);
          expect(r.log).toContain('(./main.tex');
        }
        const normalPdf = normal.outputs.get('main.pdf') as Uint8Array;
        const draftPdf = draft.outputs.get('main.pdf') as Uint8Array;

        // The PNG (and its soft mask) and the included PDF are in the normal PDF, not in the draft one.
        expect(xobjects(normalPdf).images).toBeGreaterThanOrEqual(1);
        expect(xobjects(normalPdf).forms).toBeGreaterThanOrEqual(1);
        expect(xobjects(draftPdf)).toEqual({ images: 0, forms: 0 });
        expect(draftPdf.length).toBeLessThan(normalPdf.length / 20);

        // TikZ draws as before: the line from (0,0) to (1 cm, 1 cm) is in a content stream
        // (28.45 in TeX points from pdfTeX and LuaTeX, 28.35 in PDF points through xdvipdfmx).
        const line = /\b28\.(?:45|34)\d*\s+28\.(?:45|34)\d*\s+l\b/;
        expect(pdfTexts(normalPdf).some((t) => line.test(t))).toBe(true);
        expect(pdfTexts(draftPdf).some((t) => line.test(t))).toBe(true);

        // The same layout: same pages, the text after the images in the same place.
        const a = readSynctex(normal.outputs);
        const b = readSynctex(draft.outputs);
        expect(b.heights).toEqual(a.heights);
        expect(b.index.files).toEqual(a.index.files);
        for (const lineNo of [5, 13]) {
          const [boxA] = sourceToPdf(a.index, a.engineName('main.tex'), lineNo);
          const [boxB] = sourceToPdf(b.index, b.engineName('main.tex'), lineNo);
          expect(boxA, `line ${lineNo}`).toBeDefined();
          expect(boxB?.page).toBe(boxA?.page);
          expect(boxB?.x).toBeCloseTo(boxA?.x ?? NaN, 2);
          expect(boxB?.y).toBeCloseTo(boxA?.y ?? NaN, 2);
        }

        expect(draft.ms).toBeLessThan(normal.ms);
        console.info(
          `${engine}: ${SIDE}x${SIDE} RGBA PNG of ${((sources.get('figures/big.png')?.length ?? 0) / 1e6).toFixed(1)} MB; ` +
            `normal ${normal.ms.toFixed(0)} ms, PDF ${(normalPdf.length / 1e6).toFixed(2)} MB; draft ${draft.ms.toFixed(0)} ms, PDF ${(draftPdf.length / 1e3).toFixed(0)} kB`,
        );
      },
      TIMEOUT,
    );
  }
});
