// Fixtures written by scripts/make-fixtures.mjs. Keep the colors and marks in sync.
export type Rgb = readonly [number, number, number];

export const SOLID: Record<'a' | 'b' | 'c', readonly Rgb[]> = {
  a: [
    [220, 40, 40],
    [40, 160, 60],
    [40, 80, 220],
  ],
  b: [
    [240, 150, 20],
    [140, 40, 180],
    [20, 160, 160],
  ],
  c: [
    [230, 210, 30],
    [230, 90, 160],
    [110, 110, 110],
  ],
};

/** Black 10 x 10 pt marks in solid-a.pdf: page number and the mark's center, in PDF points. */
export const MARKS = [
  { page: 1, x: 105, y: 205 },
  { page: 2, x: 405, y: 605 },
] as const;

export interface FixtureBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** mixed.pdf: white pages of three sizes, black boxes near the top and the bottom of each, a gray paragraph-sized box on page 3. */
export const MIXED = {
  sizes: [
    { width: 612, height: 792 },
    { width: 842, height: 595 },
    { width: 420, height: 595 },
  ],
  top: [
    { page: 1, x: 60, y: 740, width: 80, height: 20 },
    { page: 2, x: 700, y: 560, width: 60, height: 20 },
    { page: 3, x: 30, y: 560, width: 40, height: 16 },
  ],
  bottom: [
    { page: 1, x: 400, y: 20, width: 100, height: 15 },
    { page: 2, x: 50, y: 10, width: 120, height: 20 },
    { page: 3, x: 300, y: 12, width: 60, height: 14 },
  ],
  paragraph: { page: 3, x: 40, y: 120, width: 340, height: 300 },
} as const satisfies { sizes: readonly { width: number; height: number }[]; top: readonly FixtureBox[]; bottom: readonly FixtureBox[]; paragraph: FixtureBox };

const urls = {
  mixed: new URL('./fixtures/mixed.pdf', import.meta.url),
  'solid-a': new URL('./fixtures/solid-a.pdf', import.meta.url),
  'solid-b': new URL('./fixtures/solid-b.pdf', import.meta.url),
  'solid-c': new URL('./fixtures/solid-c.pdf', import.meta.url),
  'article-20': new URL('./fixtures/article-20.pdf', import.meta.url),
  landscape: new URL('./fixtures/landscape.pdf', import.meta.url),
};

export type FixtureName = keyof typeof urls;

export async function loadFixture(name: FixtureName): Promise<Uint8Array> {
  const response = await fetch(urls[name]);
  if (!response.ok) throw new Error(`fixture ${name}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
