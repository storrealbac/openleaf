// Where known words of SYNCTEX_PROJECT (synctex.real.test-data.ts) are in the
// PDFs of the same capture, per engine: the expected answers of synctex.test.ts.
//
// How these were read: libs/compiler-busytex/scripts/capture-synctex.gen.ts
// wrote each engine's PDF to libs/compiler-busytex/build/synctex-capture/ (not
// tracked). pdf.js (pdfjs-dist 6.5.438, the viewer's version) opened each one
// in Node; `page.view` gave the page heights and `getTextContent()` the text
// items. For an item, `transform[4]` is the x of its start and `transform[5]`
// the y of its baseline, both in PDF points from the bottom left of the page,
// the convention of the contract. `x` below is the x of the word: the item's x
// when the word starts the item (every word below does). There is no native
// `synctex` on the machine that made them, so nothing here comes from it.
//
// file and line: where the word is in SYNCTEX_PROJECT. `pdfLine` is the line
// SyncTeX itself attributes the word to, when the engine tags it elsewhere:
// display math is tagged with the line of \end{equation}, not of the formula.

export interface WordPlace {
  word: string;
  page: number;
  x: number;
  /** Baseline. */
  y: number;
  file: string;
  line: number;
  pdfLine?: number;
}

/** MediaBox heights in PDF points, page by page (10 cm = 283.465 pt; xdvipdfmx writes two decimals). */
export const PAGE_HEIGHTS: Readonly<Record<string, readonly number[]>> = {
  pdflatex: [283.465, 283.465, 283.465, 283.465],
  xelatex: [283.46, 283.46, 283.46, 283.46],
  lualatex: [283.465, 283.465, 283.465, 283.465],
};

const MAIN = 'main.tex';
const ONE = 'chapters/one.tex';
const TWO = 'chapters/two.tex';
const THREE = 'chapters/deep/three.tex';

/** The words, with what all three engines agree on; the per-engine positions follow. */
const WORDS: readonly Omit<WordPlace, 'page' | 'x' | 'y'>[] = [
  { word: 'Alphastart', file: MAIN, line: 5 }, // top of page 1
  { word: 'Methods', file: MAIN, line: 9 }, // \section on line 8, its argument on line 9
  { word: 'Gammaone', file: ONE, line: 1 }, // \input level one
  { word: 'Deltatwo', file: TWO, line: 1 }, // level two, on the same output line as level one
  { word: 'Epsilonthree', file: THREE, line: 2 }, // level three
  { word: 'E', file: MAIN, line: 13, pdfLine: 14 }, // display math
  { word: 'Tablecell', file: MAIN, line: 19 }, // a table row
  { word: 'Figure', file: MAIN, line: 26 }, // the figure's caption
  { word: 'Zulubottom', file: MAIN, line: 29 }, // bottom of page 2
  { word: 'Longline1', file: MAIN, line: 31 }, // top of page 3: line 31 starts here...
  { word: 'Longline23', file: MAIN, line: 31 }, // ...is at the bottom of page 3...
  { word: 'Longline24', file: MAIN, line: 31 }, // ...and goes on at the top of page 4
  { word: 'Omegaclosing', file: MAIN, line: 33 },
];

/** page, x, baseline y of each word of WORDS, in order, as pdf.js read them. */
const POSITIONS: Readonly<Record<string, readonly (readonly [number, number, number])[]>> = {
  pdflatex: [
    [1, 57.46, 230.98], [1, 66.73, 198.04], [1, 42.52, 176.22], [1, 178.47, 176.22], [1, 42.52, 164.26], [1, 150.71, 140.35],
    [2, 124.93, 232.58], [2, 107.36, 134.45], [2, 57.46, 42.52], [3, 57.46, 230.98], [3, 120.44, 51.65], [4, 42.52, 230.98], [4, 57.46, 135.34],
  ],
  xelatex: [
    [1, 57.46, 230.98], [1, 64.93, 198.02], [1, 42.52, 176.19], [1, 178.47, 176.19], [1, 42.52, 164.24], [1, 150.71, 140.32],
    [2, 124.93, 232.58], [2, 107.35, 134.45], [2, 57.46, 42.52], [3, 57.46, 230.98], [3, 120.44, 51.66], [4, 42.52, 230.98], [4, 57.46, 135.34],
  ],
  lualatex: [
    [1, 57.46, 230.98], [1, 64.94, 198.02], [1, 42.52, 176.19], [1, 178.47, 176.19], [1, 42.52, 164.24], [1, 150.71, 140.32],
    [2, 124.93, 232.58], [2, 107.35, 134.45], [2, 57.46, 42.52], [3, 57.46, 230.98], [3, 120.44, 51.66], [4, 42.52, 230.98], [4, 57.46, 135.34],
  ],
};

export function wordPlaces(engine: string): WordPlace[] {
  const positions = POSITIONS[engine] ?? [];
  return WORDS.map((w, i) => {
    const [page, x, y] = positions[i] ?? [0, 0, 0];
    return { ...w, page, x, y };
  });
}
