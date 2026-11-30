import { describe, expect, it } from 'vitest';
import { pdfPageHeights } from './pdf-pages';

const encoder = new TextEncoder();
const latin1 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** Node's zlib, reached without Node's types (this package is typed for the browser). */
const zlib = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:zlib'): { deflateSync(b: Uint8Array): Uint8Array; inflateSync(b: Uint8Array): Uint8Array } } }).process.getBuiltinModule('node:zlib');
const inflate = (b: Uint8Array): Uint8Array => new Uint8Array(zlib.inflateSync(b));

/** A classic PDF (xref table, every object at the top level) of these objects, numbered from 1. */
function plainPdf(objects: readonly string[], root = 1): Uint8Array {
  let body = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${root} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return latin1(body);
}

/**
 * A PDF laid out as pdfTeX, LuaTeX and xdvipdfmx write theirs: the page tree in
 * a compressed object stream, a binary content stream before it, and a
 * compressed xref stream holding the /Root.
 */
function compressedPdf(): Uint8Array {
  const inStream = [
    '<< /Type /Catalog /Pages 3 0 R >>', // 2
    '<< /Type /Pages /Kids [5 0 R 4 0 R] /Count 2 /MediaBox [0 0 340.157 283.465] >>', // 3
    '<< /Type /Page /Parent 3 0 R /Contents 1 0 R >>', // 4: the second page, inheriting the box
    '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 595.276 841.89] /Contents 1 0 R >>', // 5: the first page
  ];
  let header = '';
  let data = '';
  inStream.forEach((obj, i) => {
    header += `${i + 2} ${data.length} `;
    data += `${obj}\n`;
  });
  const objstm = zlib.deflateSync(encoder.encode(header + data));
  // Bytes that look like objects, inside a stream the reader must step over by its /Length.
  const binary = latin1('9 0 obj << /Type /Page /MediaBox [0 0 1 1] >> endobj \x00\xff\x10 endstream');
  const parts: (string | Uint8Array)[] = [
    '%PDF-1.5\n',
    `1 0 obj\n<< /Length ${binary.length} >>\nstream\n`, binary, '\nendstream\nendobj\n',
    `6 0 obj\n<< /Type /ObjStm /N 4 /First ${header.length} /Filter /FlateDecode /Length ${objstm.length} >>\nstream\n`, objstm, '\nendstream\nendobj\n',
  ];
  const xref = zlib.deflateSync(new Uint8Array([1, 0, 0, 0]));
  parts.push(`7 0 obj\n<< /Type /XRef /Size 8 /Root 2 0 R /W [1 2 1] /Filter /FlateDecode /Length ${xref.length} >>\nstream\n`, xref, '\nendstream\nendobj\nstartxref\n0\n%%EOF\n');
  const chunks = parts.map((p) => (typeof p === 'string' ? latin1(p) : p));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

describe('pdfPageHeights', () => {
  it('reads the MediaBox of each page of a classic PDF', () => {
    const pdf = plainPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>',
    ]);
    expect(pdfPageHeights(pdf, inflate)).toEqual([792]);
  });

  it('follows the page tree in order, inheriting the MediaBox, through nested and indirect nodes', () => {
    const pdf = plainPdf([
      '<< /Type /Catalog /Pages 2 0 R >>', // 1
      '<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 3 /MediaBox 7 0 R >>', // 2
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200.5] >>', // 3: last page
      '<< /Type /Pages /Parent 2 0 R /Kids [6 0 R 5 0 R] /Count 2 >>', // 4
      '<< /Type /Page /Parent 4 0 R >>', // 5: second page, inherits [0 0 300 400]
      '<< /Type /Page /Parent 4 0 R /MediaBox [ 0 0 595.28 841.89 ] >>', // 6: first page
      '[0 0 300 400]', // 7
    ]);
    expect(pdfPageHeights(pdf, inflate)).toEqual([841.89, 400, 200.5]);
  });

  it('reads pages from a compressed object stream, stepping over binary streams', () => {
    expect(pdfPageHeights(compressedPdf(), inflate)).toEqual([841.89, 283.465]);
  });

  it('answers null for bytes that are not a PDF, a PDF with no page tree, or data it cannot inflate', () => {
    expect(pdfPageHeights(encoder.encode('not a pdf'), inflate)).toBeNull();
    expect(pdfPageHeights(plainPdf(['<< /Type /Catalog >>']), inflate)).toBeNull();
    expect(pdfPageHeights(compressedPdf(), () => {
      throw new Error('not zlib');
    })).toBeNull();
  });

  it('refuses a page tree that loops', () => {
    const pdf = plainPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [2 0 R] /Count 1 >>']);
    expect(pdfPageHeights(pdf, inflate)).toBeNull();
  });
});
