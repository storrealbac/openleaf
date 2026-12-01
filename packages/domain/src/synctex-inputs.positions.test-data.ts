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

const BETA = 'Betamain before Iotainline words';
const ETA = 'Etamain words then Kappainline second words.';
const EPS = 'Epsilondeep text two levels down.';
export const INPUT_WORDS: readonly InputWord[] = [
  { word: 'Alphamain', x: 150.71, y: 707.13, file: 'main.tex', line: 3 },
  { word: 'Deltaone', x: 150.71, y: 695.17, file: 'chapters/one.tex', line: 1 },
  { word: 'Epsilondeep', x: 150.71, y: 683.21, file: 'chapters/deep/two.tex', line: 2 },
  { word: 'down.', x: item(148.71, 147.47, EPS, 'down.'), y: 683.21, file: 'chapters/deep/two.tex', line: 2 },
  { word: 'before', x: item(148.71, 144.98, BETA, 'before'), y: 671.26, file: 'main.tex', line: 7 },
  { word: 'Iotainline', x: item(148.71, 144.98, BETA, 'Iotainline'), y: 671.26, file: 'chapters/inline.tex', line: 1 },
  { word: 'words', x: item(148.71, 144.98, BETA, 'words'), y: 671.26, file: 'chapters/inline.tex', line: 1 },
  { word: 'Zetamain', x: 302.34, y: 671.26, file: 'main.tex', line: 7 },
  { word: 'then', x: item(148.71, 212.42, ETA, 'then'), y: 659.3, file: 'main.tex', line: 9 },
  { word: 'Kappainline', x: item(148.71, 212.42, ETA, 'Kappainline'), y: 659.3, file: 'chapters/inline2.tex', line: 1 },
  { word: 'second', x: item(148.71, 212.42, ETA, 'second'), y: 659.3, file: 'chapters/inline2.tex', line: 1 },
  { word: 'Thetamain', x: 377.39, y: 659.3, file: 'main.tex', line: 11 },
  { word: 'after', x: 135.77, y: 647.35, file: 'main.tex', line: 11 },
];
