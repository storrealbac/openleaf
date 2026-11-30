// \input files that begin or end inside a paragraph of the file that inputs
// them (real data, synctex-inputs.real.test-data.ts): TeX breaks the
// paragraph into lines, and tags the line boxes, in the outer file; the
// records inside still say where each piece of text came from.
import { describe, expect, it } from 'vitest';
import { parseSynctex, pdfToSource, sourceToPdf, type SynctexIndex } from './synctex';
import { REAL_INPUTS_SYNCTEX } from './synctex-inputs.real.test-data';
import { INPUTS_PAGE_HEIGHTS, INPUT_WORDS } from './synctex-inputs.positions.test-data';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

const nameOf = (index: SynctexIndex, path: string): string => {
  const name = index.files.find((f) => f.endsWith(`/./${path}`));
  if (name === undefined) throw new Error(`no input for ${path}`);
  return name;
};
const pathOf = (file: string | undefined): string | undefined => file?.replace(/^.*\/\.\//, '');

describe.each(ENGINES)('\\input inside a paragraph, from %s', (engine) => {
  const index = parseSynctex(REAL_INPUTS_SYNCTEX[engine] ?? '', { pageHeights: INPUTS_PAGE_HEIGHTS[engine] });

  it.each(INPUT_WORDS.map((w) => [w.word, w] as const))('a click on %s gives its own file and line', (_, w) => {
    const place = pdfToSource(index, 1, w.x, w.y + 2);
    expect({ file: pathOf(place?.file), line: place?.line }).toEqual({ file: w.file, line: w.line });
  });

  it('a click past the end of the text of an \\input file whose paragraph ends in its parent gives the \\input file', () => {
    // The engine test's click: the middle of the box sourceToPdf gives for that line, right of the text.
    const [box] = sourceToPdf(index, nameOf(index, 'chapters/deep/two.tex'), 2);
    if (!box) throw new Error('no box for chapters/deep/two.tex:2');
    const place = pdfToSource(index, 1, box.x + box.width / 2, box.y + box.height / 2);
    expect({ file: pathOf(place?.file), line: place?.line }).toEqual({ file: 'chapters/deep/two.tex', line: 2 });
    // And further right, near the margin.
    expect(pathOf(pdfToSource(index, 1, box.x + box.width - 2, box.y + box.height / 2)?.file)).toBe('chapters/deep/two.tex');
  });

  it('the space after an \\input, before the parent\'s next word, gives that word\'s line', () => {
    // Between "words." of chapters/inline2.tex (ends near 361 pt) and Thetamain (starts at 375.4 pt).
    const place = pdfToSource(index, 1, 372, 661.3);
    expect({ file: pathOf(place?.file), line: place?.line }).toEqual({ file: 'main.tex', line: 11 });
  });

  it('every line of every file answers sourceToPdf on the line that shows it', () => {
    for (const w of INPUT_WORDS) {
      const boxes = sourceToPdf(index, nameOf(index, w.file), w.line);
      expect(boxes.some((b) => b.y <= w.y + 2 && w.y + 2 <= b.y + b.height), `${w.file}:${w.line}`).toBe(true);
    }
  });
});
