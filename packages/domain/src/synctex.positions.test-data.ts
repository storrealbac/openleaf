export interface WordPlace {
  word: string;
  page: number;
  x: number;
  y: number;
  file: string;
  line: number;
  pdfLine?: number;
}

export const PAGE_HEIGHTS: Readonly<Record<string, readonly number[]>> = {
  pdflatex: [283.465, 283.465, 283.465, 283.465],
  xelatex: [283.46, 283.46, 283.46, 283.46],
  lualatex: [283.465, 283.465, 283.465, 283.465],
};

const MAIN = 'main.tex';
const ONE = 'chapters/one.tex';
const TWO = 'chapters/two.tex';
const THREE = 'chapters/deep/three.tex';

const WORDS: readonly Omit<WordPlace, 'page' | 'x' | 'y'>[] = [
  { word: 'Alphastart', file: MAIN, line: 5 },
  { word: 'Methods', file: MAIN, line: 9 },
  { word: 'Gammaone', file: ONE, line: 1 },
  { word: 'Deltatwo', file: TWO, line: 1 },
  { word: 'Epsilonthree', file: THREE, line: 2 },
  { word: 'E', file: MAIN, line: 13, pdfLine: 14 },
  { word: 'Tablecell', file: MAIN, line: 19 },
  { word: 'Figure', file: MAIN, line: 26 },
  { word: 'Zulubottom', file: MAIN, line: 29 },
  { word: 'Longline1', file: MAIN, line: 31 },
  { word: 'Longline23', file: MAIN, line: 31 },
  { word: 'Longline24', file: MAIN, line: 31 },
  { word: 'Omegaclosing', file: MAIN, line: 33 },
];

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
