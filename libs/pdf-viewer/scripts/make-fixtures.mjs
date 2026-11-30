// Writes the PDF fixtures used by the tests and stories into test/fixtures/.
// Run: node libs/pdf-viewer/scripts/make-fixtures.mjs
// The PDFs draw only filled rectangles (no fonts), so they render the same on
// every machine. Coordinates are PDF points, origin at the bottom-left of the page.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const outDir = path.join(import.meta.dirname, '..', 'test', 'fixtures');
const LETTER = { width: 612, height: 792 };

/** @param {{ width: number, height: number, content: string }[]} pages */
function buildPdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', ''];
  const kids = [];
  for (const page of pages) {
    const pageId = objects.length + 1;
    const contentId = pageId + 1;
    kids.push(`${pageId} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Contents ${contentId} 0 R /Resources << >> >>`);
    objects.push(`<< /Length ${page.content.length} >>\nstream\n${page.content}\nendstream`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/** @param {[number, number, number]} rgb 0..255 */
const fill = ([r, g, b]) => `${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)} rg`;
const rect = (x, y, w, h) => `${x} ${y} ${w} ${h} re f`;

/**
 * A page filled with one solid color, optionally with a 10 x 10 pt black mark
 * whose bottom-left corner is at `mark`.
 */
function solidPage(rgb, mark) {
  const parts = [fill(rgb), rect(0, 0, LETTER.width, LETTER.height)];
  if (mark) parts.push(fill([0, 0, 0]), rect(mark.x, mark.y, 10, 10));
  return { ...LETTER, content: parts.join('\n') };
}

// Keep in sync with test/fixtures.ts.
const solid = {
  a: [
    { rgb: [220, 40, 40], mark: { x: 100, y: 200 } },
    { rgb: [40, 160, 60], mark: { x: 400, y: 600 } },
    { rgb: [40, 80, 220] },
  ],
  b: [{ rgb: [240, 150, 20] }, { rgb: [140, 40, 180] }, { rgb: [20, 160, 160] }],
  c: [{ rgb: [230, 210, 30] }, { rgb: [230, 90, 160] }, { rgb: [110, 110, 110] }],
};

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A page that looks like a typeset article: a heading, paragraphs of "text" bars, a figure. */
function articlePage(n) {
  const next = random(n * 7919);
  const parts = [];
  const left = 72;
  const textWidth = LETTER.width - 2 * left;
  let y = LETTER.height - 90;
  if (n === 1) {
    parts.push(fill([30, 30, 30]), rect(left + 90, y, textWidth - 180, 18));
    y -= 30;
    parts.push(fill([110, 110, 110]), rect(left + 160, y, textWidth - 320, 9));
    y -= 40;
  }
  parts.push(fill([30, 30, 30]), rect(left, y, 120 + Math.round(next() * 100), 12));
  y -= 26;
  while (y > 90) {
    const lines = 3 + Math.floor(next() * 6);
    for (let i = 0; i < lines && y > 90; i += 1) {
      const last = i === lines - 1;
      const width = last ? Math.round(textWidth * (0.3 + next() * 0.5)) : textWidth;
      parts.push(fill([70, 70, 70]), rect(left, y, width, 6.5));
      y -= 13;
    }
    y -= 9;
    if (next() < 0.2 && y > 260) {
      parts.push(fill([215, 225, 240]), rect(left + 60, y - 140, textWidth - 120, 140));
      parts.push(fill([60, 100, 170]), rect(left + 90, y - 110, 60, 80), rect(left + 170, y - 110, 60, 50), rect(left + 250, y - 110, 60, 65));
      y -= 165;
    }
  }
  // Page number bar centered at the bottom: n short bars.
  for (let i = 0; i < n; i += 1) parts.push(fill([110, 110, 110]), rect(LETTER.width / 2 - n * 3 + i * 6, 50, 4, 8));
  return { ...LETTER, content: parts.join('\n') };
}

mkdirSync(outDir, { recursive: true });
for (const [name, pages] of Object.entries(solid)) {
  writeFileSync(path.join(outDir, `solid-${name}.pdf`), buildPdf(pages.map((p) => solidPage(p.rgb, p.mark))));
}
writeFileSync(path.join(outDir, 'article-20.pdf'), buildPdf(Array.from({ length: 20 }, (_, i) => articlePage(i + 1))));
// A one-page document in A4 landscape, to check layouts with another page size.
writeFileSync(
  path.join(outDir, 'landscape.pdf'),
  buildPdf([{ width: 842, height: 595, content: [fill([200, 230, 200]), rect(0, 0, 842, 595), fill([0, 0, 0]), rect(700, 100, 10, 10)].join('\n') }]),
);
// Three pages of different sizes on white, with black boxes near the top and the
// bottom of each, and a paragraph-sized gray box on page 3: the targets of the
// highlight and locate tests. Keep in sync with MIXED in test/fixtures.ts.
const mixed = [
  { width: 612, height: 792, boxes: [[60, 740, 80, 20], [400, 20, 100, 15]] },
  { width: 842, height: 595, boxes: [[700, 560, 60, 20], [50, 10, 120, 20]] },
  { width: 420, height: 595, boxes: [[30, 560, 40, 16], [300, 12, 60, 14]], paragraph: [40, 120, 340, 300] },
];
writeFileSync(
  path.join(outDir, 'mixed.pdf'),
  buildPdf(
    mixed.map((p) => ({
      width: p.width,
      height: p.height,
      content: [
        ...(p.paragraph ? [fill([150, 150, 150]), rect(...p.paragraph)] : []),
        fill([0, 0, 0]),
        ...p.boxes.map((b) => rect(...b)),
      ].join('\n'),
    })),
  ),
);
console.log(`fixtures written to ${outDir}`);
