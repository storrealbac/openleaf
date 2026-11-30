// Where words of SYNCTEX_INPUTS_PROJECT (synctex-inputs.real.test-data.ts) are
// in the PDFs of the same capture, read with pdf.js as synctex.positions.test-data.ts
// says. pdf.js gives one text item per run of a line here, so a word inside an
// item has no position of its own: its `x` is the middle of the word estimated
// from its characters' offset in the item (item x + width * (offset of the
// word's middle character) / (item length)); every such word has at least four
// letters, wide enough for the estimate to fall inside it. `y` is the item's
// baseline. Pages are A4 (841.89 pt high) on all three engines.

export interface InputWord {
  word: string;
  x: number;
  y: number;
  file: string;
  line: number;
}

export const INPUTS_PAGE_HEIGHTS: Readonly<Record<string, readonly number[]>> = {
  pdflatex: [841.89],
  xelatex: [841.89],
  lualatex: [841.89],
};

const item = (x: number, width: number, text: string, word: string): number => {
  const at = text.indexOf(word);
  if (at < 0) throw new Error(`${word} not in ${text}`);
  return x + (width * (at + word.length / 2)) / text.length;
};

/** The same for all three engines: their items differ by under 0.03 pt. */
const BETA = 'Betamain before Iotainline words';
const ETA = 'Etamain words then Kappainline second words.';
const EPS = 'Epsilondeep text two levels down.';
export const INPUT_WORDS: readonly InputWord[] = [
  { word: 'Alphamain', x: 150.71, y: 707.13, file: 'main.tex', line: 3 },
  { word: 'Deltaone', x: 150.71, y: 695.17, file: 'chapters/one.tex', line: 1 },
  { word: 'Epsilondeep', x: 150.71, y: 683.21, file: 'chapters/deep/two.tex', line: 2 },
  // The last word of an \input file whose paragraph ends in the file that inputs it.
  { word: 'down.', x: item(148.71, 147.47, EPS, 'down.'), y: 683.21, file: 'chapters/deep/two.tex', line: 2 },
  // An \input in the middle of a line: the words before it, in it, after it.
  { word: 'before', x: item(148.71, 144.98, BETA, 'before'), y: 671.26, file: 'main.tex', line: 7 },
  { word: 'Iotainline', x: item(148.71, 144.98, BETA, 'Iotainline'), y: 671.26, file: 'chapters/inline.tex', line: 1 },
  { word: 'words', x: item(148.71, 144.98, BETA, 'words'), y: 671.26, file: 'chapters/inline.tex', line: 1 },
  { word: 'Zetamain', x: 302.34, y: 671.26, file: 'main.tex', line: 7 },
  // An \input on a line of its own inside a paragraph: the parent's text just before and just after it.
  { word: 'then', x: item(148.71, 212.42, ETA, 'then'), y: 659.3, file: 'main.tex', line: 9 },
  { word: 'Kappainline', x: item(148.71, 212.42, ETA, 'Kappainline'), y: 659.3, file: 'chapters/inline2.tex', line: 1 },
  { word: 'second', x: item(148.71, 212.42, ETA, 'second'), y: 659.3, file: 'chapters/inline2.tex', line: 1 },
  { word: 'Thetamain', x: 377.39, y: 659.3, file: 'main.tex', line: 11 },
  { word: 'after', x: 135.77, y: 647.35, file: 'main.tex', line: 11 },
];
