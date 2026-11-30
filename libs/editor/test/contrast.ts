// WCAG 2.x contrast (https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio), computed from the
// colour strings the extensions use. Shared by the diff's and the review marks' colour tests.

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Relative luminance of `#rrggbb` or `oklch(L C H)`; `var(--x, fallback)` reads the fallback. */
export function luminance(colour: string): number {
  const v = /^var\(--[\w-]+,\s*(.+)\)$/.exec(colour.trim());
  if (v?.[1]) return luminance(v[1]);
  const hex = /^#([0-9a-f]{6})$/i.exec(colour);
  if (hex?.[1]) {
    const n = parseInt(hex[1], 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => linear(x / 255)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const ok = /^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)\)$/.exec(colour);
  if (ok?.[1] && ok[2] && ok[3]) {
    // https://bottosson.github.io/posts/oklab/ : OKLab to linear sRGB.
    const [L, C, H] = [Number(ok[1]), Number(ok[2]), Number(ok[3])];
    const a = C * Math.cos((H * Math.PI) / 180);
    const b = C * Math.sin((H * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const R = clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
    const G = clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
    const B = clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  }
  throw new Error(`cannot read the colour ${colour}`);
}

export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
