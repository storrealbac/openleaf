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

const urls = {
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
