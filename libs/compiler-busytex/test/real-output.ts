import { pdfPageHeights, parseSynctex, type SynctexIndex } from '@core/domain';
// eslint-disable-next-line openleaf/boundaries
import { createZipArchive } from '../../archive-zip/src/index';
import { projectPaths } from '@core/application';

export const archive = createZipArchive();

export interface ReadSynctex {
  text: string;
  index: SynctexIndex;
  heights: number[];
  paths: Map<string, string | null>;
  engineName(path: string): string;
}

export function readSynctex(outputs: ReadonlyMap<string, Uint8Array>, mainFile = 'main.tex'): ReadSynctex {
  const base = mainFile.replace(/\.tex$/, '');
  const gz = outputs.get(`${base}.synctex.gz`);
  const pdf = outputs.get(`${base}.pdf`);
  if (!gz || !pdf) throw new Error(`no SyncTeX data or no PDF in ${[...outputs.keys()].join(', ')}`);
  const text = new TextDecoder().decode(archive.gunzip(gz));
  const heights = pdfPageHeights(pdf, (z) => archive.inflate(z));
  if (!heights) throw new Error('pdfPageHeights could not read the PDF');
  const index = parseSynctex(text, { pageHeights: heights });
  const paths = projectPaths(index.files, mainFile);
  return {
    text,
    index,
    heights,
    paths,
    engineName(path) {
      for (const [name, mapped] of paths) if (mapped === path) return name;
      throw new Error(`no SyncTeX input maps to ${path}: ${index.files.join(', ')}`);
    },
  };
}

export function pdfTexts(pdf: Uint8Array): string[] {
  const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);
  const raw = latin1(pdf);
  const texts = [raw];
  const re = /stream\r?\n/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    try {
      texts.push(latin1(archive.inflate(pdf.subarray(start, end))));
    } catch {}
    re.lastIndex = end + 'endstream'.length;
  }
  return texts;
}

export function xobjects(pdf: Uint8Array): { images: number; forms: number } {
  const raw = new TextDecoder('latin1').decode(pdf);
  return { images: raw.match(/\/Subtype\s*\/Image\b/g)?.length ?? 0, forms: raw.match(/\/Subtype\s*\/Form\b/g)?.length ?? 0 };
}
