import { describe, expect, it } from 'vitest';
import { SynctexFormatError, parseSynctex, pdfToSource, sourceToPdf, startSynctexParse, type PdfBox, type SynctexIndex } from './synctex';
import { REAL_SYNCTEX } from './synctex.real.test-data';
import { PAGE_HEIGHTS, wordPlaces } from './synctex.positions.test-data';

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'] as const;

/** The engine's name of a project file: the engine writes `<project dir>/./<path>`. */
function engineName(index: SynctexIndex, path: string): string {
  const name = index.files.find((f) => f === path || f.endsWith(`/${path}`));
  if (name === undefined) throw new Error(`no input named like ${path} in ${index.files.join(', ')}`);
  return name;
}

const contains = (box: PdfBox | undefined, page: number, x: number, y: number): boolean =>
  box !== undefined && box.page === page && box.x <= x && x <= box.x + box.width && box.y <= y && y <= box.y + box.height;

function realIndex(engine: string): SynctexIndex {
  const text = REAL_SYNCTEX[engine];
  if (text === undefined) throw new Error(`no fixture for ${engine}`);
  return parseSynctex(text, { pageHeights: PAGE_HEIGHTS[engine] });
}

describe.each(ENGINES)('real SyncTeX data from %s', (engine) => {
  const index = realIndex(engine);
  const words = wordPlaces(engine);
  const box = (path: string, line: number): PdfBox[] => sourceToPdf(index, engineName(index, path), line);

  it('lists the inputs as the engine wrote them, and counts the pages', () => {
    expect(index.pages).toBe(4);
    expect(index.files).toContain('/home/web_user/project_dir/./main.tex');
    expect(index.files).toContain('/home/web_user/project_dir/./chapters/deep/three.tex');
    expect(index.files.some((f) => f.endsWith('/article.cls'))).toBe(true);
  });

  // The expected box: the one the word is drawn in. A point 1 pt right of the
  // word's start and 1 pt above its baseline is inside the word's glyphs.
  // Longline23 and Longline24 are further on in line 31, whose first box is at Longline1.
  const firsts = words.filter((w) => w.word !== 'Longline23' && w.word !== 'Longline24');
  it.each(firsts.map((w) => [w.word, w] as const))('sourceToPdf: the line of %s answers first with the box the word is drawn in', (_, w) => {
    const boxes = box(w.file, w.line);
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes[0], JSON.stringify(boxes)).toSatisfy((b: PdfBox) => contains(b, w.page, w.x + 1, w.y + 1));
  });

  // The expected line: where the word is in the source (or where SyncTeX tags it, for display math).
  it.each(words.map((w) => [w.word, w] as const))('pdfToSource: a point on %s maps back to its file and line', (_, w) => {
    const place = pdfToSource(index, w.page, w.x + 2, w.y + 2);
    expect(place).not.toBeNull();
    expect(place?.file).toBe(engineName(index, w.file));
    expect(place?.line).toBe(w.pdfLine ?? w.line);
    expect(place?.column).toBeNull();
  });

  it('a line across a page break answers with its first box, on page 3, and only on pages 3 and 4', () => {
    const boxes = box('main.tex', 31);
    const [first, second, third] = [words[9], words[10], words[11]];
    if (!first || !second || !third) throw new Error('fixture words missing');
    expect(contains(boxes[0], 3, first.x + 1, first.y + 1)).toBe(true);
    expect(boxes.some((b) => contains(b, 3, second.x + 1, second.y + 1))).toBe(true);
    expect(boxes.some((b) => contains(b, 4, third.x + 1, third.y + 1))).toBe(true);
    expect(new Set(boxes.map((b) => b.page))).toEqual(new Set([3, 4]));
  });

  it('a blank line, a comment and a \\section whose argument is on the next line answer with the next line that set a box', () => {
    const methods = box('main.tex', 9);
    for (const line of [6, 7, 8]) expect(box('main.tex', line)[0], `line ${line}`).toEqual(methods[0]);
    // The formula on line 13 sets nothing of its own: display math is tagged at \end{equation}.
    expect(box('main.tex', 13)[0]).toEqual(box('main.tex', 14)[0]);
    // The blank line after the long paragraph answers with the next paragraph, never with the paragraph's last line.
    const omega = words[12];
    if (!omega) throw new Error('fixture words missing');
    expect(contains(box('main.tex', 32)[0], 4, omega.x + 1, omega.y + 1)).toBe(true);
  });

  it('answers nothing for a line with no box within a few lines, a line past the end, or a file it does not know', () => {
    expect(box('main.tex', 1)).toEqual([]);
    expect(box('main.tex', 500)).toEqual([]);
    expect(sourceToPdf(index, 'nowhere.tex', 5)).toEqual([]);
    expect(sourceToPdf(index, 'main.tex', 5)).toEqual([]); // not as the engine wrote it
  });

  it('pdfToSource: the nearest box within a short distance, else nothing', () => {
    const alpha = words[0];
    if (!alpha) throw new Error('fixture words missing');
    // Between two lines of the long paragraph (baselines 12 pt apart): the line just above or below.
    const between = pdfToSource(index, 3, 100, 227.5);
    expect(between?.line).toBe(31);
    // Just left of the text block, level with Alphastart.
    expect(pdfToSource(index, 1, 38, alpha.y + 2)?.line).toBe(5);
    // A corner of the page, and pages that do not exist.
    expect(pdfToSource(index, 1, 3, 3)).toBeNull();
    expect(pdfToSource(index, 0, 100, 100)).toBeNull();
    expect(pdfToSource(index, 5, 100, 100)).toBeNull();
  });

  it('reads the same index in slices', () => {
    const parse = startSynctexParse(REAL_SYNCTEX[engine] ?? '', { pageHeights: PAGE_HEIGHTS[engine] });
    let slices = 0;
    let sliced: SynctexIndex | null = null;
    while (!sliced) {
      sliced = parse.step(50);
      slices++;
      if (slices > 1000) throw new Error('never finished');
    }
    expect(slices).toBeGreaterThan(5);
    expect(parse.step(50)).toBe(sliced);
    expect(sliced.files).toEqual(index.files);
    for (const w of words) {
      expect(sourceToPdf(sliced, engineName(index, w.file), w.line)).toEqual(box(w.file, w.line));
      expect(pdfToSource(sliced, w.page, w.x + 2, w.y + 2)).toEqual(pdfToSource(index, w.page, w.x + 2, w.y + 2));
    }
  });

  it('a truncated file throws SynctexFormatError wherever it is cut', () => {
    const text = REAL_SYNCTEX[engine] ?? '';
    const end = text.indexOf('Postamble:');
    expect(end).toBeGreaterThan(0);
    for (let cut = 0; cut < end; cut += 211) {
      expect(() => parseSynctex(text.slice(0, cut)), `cut at ${cut}`).toThrow(SynctexFormatError);
    }
  });
});

// Hand-written data in the format of synctex(5), for what the real data does not show.
const PRE = (unit = 1, mag = 1000, x = 0, y = 0): string =>
  `SyncTeX Version:1\nInput:1:./a.tex\nInput:2:/abs//b.tex\nOutput:pdf\nMagnification:${mag}\nUnit:${unit}\nX Offset:${x}\nY Offset:${y}\nContent:\n`;
const POST = '!40\nPostamble:\nCount:9\n!20\nPost scriptum:\n';
const SP_PER_BP = 65781.76;

/** One page with one hbox on line 3 of a.tex: 100 bp from the left, baseline 200 bp from the top, 50 bp wide, 8 bp high, 2 bp deep. */
const oneBox = (unit = 1, mag = 1000, x = 0, y = 0, post = POST): string => {
  const s = (bp: number): number => Math.round((bp * SP_PER_BP) / unit / (mag / 1000));
  return (
    `${PRE(unit, mag, x, y)}!100\n{1\n[1,1:0,0:${s(300)},${s(300)},0\n` +
    `(1,9:${s(100)},${s(200)}:${s(50)},${s(8)},${s(2)}\n` +
    `g1,3:${s(110)},${s(200)}\ng1,3:${s(130)},${s(200)}\nx1,3:${s(140)},${s(200)}\nk1,9:${s(150)},${s(200)}:${s(5)}\n)\n]\n!10\n}1\n${post}`
  );
};

describe('the format', () => {
  it('converts scaled units measured from the top into PDF points from the bottom left', () => {
    const index = parseSynctex(oneBox(), { pageHeights: [400] });
    const [b] = sourceToPdf(index, './a.tex', 3);
    // The hbox that holds the line's records.
    expect(b?.page).toBe(1);
    expect(b?.x).toBeCloseTo(100, 2);
    expect(b?.width).toBeCloseTo(50, 2);
    expect(b?.y).toBeCloseTo(400 - 202, 2); // bottom of the box: baseline plus depth, from the bottom
    expect(b?.height).toBeCloseTo(10, 2);
    expect(pdfToSource(index, 1, 120, 400 - 198)).toEqual({ file: './a.tex', line: 3, column: null });
  });

  it('applies the unit, the magnification and the offsets of the preamble', () => {
    // An old file: 8192 sp per unit, magnification 2000, offsets in units.
    const index = parseSynctex(oneBox(8192, 2000, 100, 200), { pageHeights: [400] });
    const [b] = sourceToPdf(index, './a.tex', 3);
    const offX = (100 * 8192) / SP_PER_BP;
    const offY = (200 * 8192) / SP_PER_BP;
    // Within the rounding of the data to whole units of 8192 sp (0.25 pt at magnification 2000).
    expect(Math.abs((b?.x ?? 0) - (100 + offX))).toBeLessThan(0.3);
    expect(Math.abs((b?.y ?? 0) - (400 - 202 - offY))).toBeLessThan(0.3);
    expect(Math.abs((b?.width ?? 0) - 50)).toBeLessThan(0.3);
  });

  it('lets a post scriptum override the magnification and the offsets', () => {
    const post = `${POST}Magnification:0.5\nX Offset:72bp\nY Offset:1in\n`;
    const index = parseSynctex(oneBox(1, 1000, 0, 0, post), { pageHeights: [400] });
    const [b] = sourceToPdf(index, './a.tex', 3);
    expect(b?.x).toBeCloseTo(50 + 72, 1);
    expect(b?.width).toBeCloseTo(25, 1);
    expect(b?.y).toBeCloseTo(400 - 101 - 72, 1);
  });

  it('reads a compressed point (",=") as the vertical position of the last full point', () => {
    const text = oneBox().replace(/g1,3:(\d+),\d+\ng1,3:(\d+),\d+/, 'g1,3:$1,=\ng1,3:$2,=');
    const index = parseSynctex(text, { pageHeights: [400] });
    expect(sourceToPdf(index, './a.tex', 3)[0]?.x).toBeCloseTo(100, 2);
  });

  it('skips record kinds it does not know, and the content of forms', () => {
    const extra = 'Z1,3:1,2:3\n<7\n(1,4:0,0:100000,100000,0\ng1,4:5,5\n)\n>\nf7:0,0\n?anything\n';
    const index = parseSynctex(oneBox().replace('{1\n', `${extra}{1\n`), { pageHeights: [400] });
    expect(sourceToPdf(index, './a.tex', 3)).toHaveLength(1);
    expect(sourceToPdf(index, './a.tex', 4)).toEqual([]);
  });

  it('keeps file names as written, doubled slashes included', () => {
    const index = parseSynctex(oneBox());
    expect(index.files).toEqual(['./a.tex', '/abs//b.tex']);
  });

  it('returns the column when the record has one', () => {
    const index = parseSynctex(oneBox().replace('g1,3:', 'g1,3,7:'), { pageHeights: [400] });
    expect(pdfToSource(index, 1, 105, 400 - 198)?.column).toBe(7);
  });

  it('assumes US Letter (792 pt) for a page whose height is not given', () => {
    const [b] = sourceToPdf(parseSynctex(oneBox()), './a.tex', 3);
    expect(b?.y).toBeCloseTo(792 - 202, 2);
  });

  it.each([
    ['an empty file', ''],
    ['no version line', oneBox().replace('SyncTeX Version:1\n', '')],
    ['no postamble', oneBox().replace(POST, '')],
    ['a box record with a word for a number', oneBox().replace(/\(1,9:\d+/, '(1,9:abc')],
    ['a box closed that was never opened', oneBox().replace('{1\n', '{1\n)\n')],
    ['a page never closed', oneBox().replace('}1\n', '')],
    ['a record outside any page', oneBox().replace('{1\n', 'g1,3:1,1\n{1\n')],
    ['a page closed with another number', oneBox().replace('}1\n', '}2\n')],
  ])('throws SynctexFormatError for %s', (_, text) => {
    expect(() => parseSynctex(text)).toThrow(SynctexFormatError);
  });
});

/** A pdfTeX-like file of `pages` pages, 40 lines each, a dozen words a line, from 30 chapter files. */
function bigSynctex(pages: number): { text: string; records: number } {
  const parts: string[] = ['SyncTeX Version:1\nInput:1:/p/./main.tex\n'];
  for (let f = 2; f <= 31; f++) parts.push(`Input:${f}:/p/./chapters/c${f}.tex\n`);
  parts.push('Output:pdf\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n');
  let records = 0;
  let line = 1;
  for (let p = 1; p <= pages; p++) {
    const tag = 2 + Math.floor(((p - 1) * 30) / pages);
    parts.push(`!1\n{${p}\n[1,1:4736286,49048126:22609920,43319296,0\n`);
    for (let l = 0; l < 40; l++) {
      const v = 9000000 + l * 786432;
      parts.push(`(${tag},${line + 1}:4736286,${v}:22609920,455111,127431\n`);
      for (let w = 0; w < 12; w++) {
        const h = 4736286 + w * 1800000;
        parts.push(`x${tag},${line}:${h + 1200000},${v}\ng${tag},${line}:${h + 1500000},${v}\n`);
        records += 2;
      }
      parts.push(`k${tag},${line + 1}:27346206,${v}:3000000\n)\n`);
      records += 2;
      line += 1;
    }
    parts.push(']\n!1\n}' + p + '\n');
  }
  parts.push(POST);
  return { text: parts.join(''), records };
}

describe('a 300-page document', () => {
  it('parses in one pass, and each lookup answers in well under 50 ms', () => {
    const { text, records } = bigSynctex(300);
    expect(records).toBeGreaterThan(250_000);
    const t0 = Date.now();
    const index = parseSynctex(text);
    const parseMs = Date.now() - t0;
    expect(index.pages).toBe(300);
    // Generous bounds for a slow machine; the measured figures are in the report.
    expect(parseMs).toBeLessThan(3000);

    const t1 = Date.now();
    const boxes = sourceToPdf(index, '/p/./chapters/c17.tex', 6200);
    const toPdfMs = Date.now() - t1;
    expect(boxes[0]?.page).toBe(155);
    const t2 = Date.now();
    const place = pdfToSource(index, 155, 100, 792 - 9000000 / SP_PER_BP);
    const toSourceMs = Date.now() - t2;
    expect(place).toEqual({ file: '/p/./chapters/c17.tex', line: 6161, column: null });
    expect(toPdfMs).toBeLessThan(50);
    expect(toSourceMs).toBeLessThan(50);
    console.info(`300 pages, ${records} records, ${(text.length / 1e6).toFixed(1)} MB: parse ${parseMs} ms, sourceToPdf ${toPdfMs} ms, pdfToSource ${toSourceMs} ms`);
  });
});
