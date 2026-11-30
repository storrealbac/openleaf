import { describe, expect, it } from 'vitest';
import { diffBackgrounds, diffColours } from '../src/diff-view/colours';
import { editorPalettes } from '../src/theme';

// WCAG 2.x contrast (https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio) of every text colour
// the diff draws (the editor's plain text and each colour of its highlight style) on every
// diff background, from the same constants the extensions use.

const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Relative luminance of `#rrggbb` or `oklch(L C H)`; `var(--x, fallback)` reads the fallback. */
function luminance(colour: string): number {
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

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('diff colours', () => {
  it('reads colours as a browser does', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1, 5);
    expect(luminance('oklch(1 0 0)')).toBeCloseTo(1, 3);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    // axe's figure for blue-700 on white is 6.70.
    expect(contrast('#1d4ed8', '#ffffff')).toBeCloseTo(6.7, 1);
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`gives every highlight colour 4.5:1 on every diff background (${theme})`, () => {
      const p = editorPalettes[theme];
      const texts = { foreground: p.foreground, ...p.syntax };
      const failures: string[] = [];
      let worst = Infinity;
      for (const background of diffBackgrounds(diffColours[theme])) {
        for (const [name, colour] of Object.entries(texts)) {
          const ratio = contrast(colour, background);
          worst = Math.min(worst, ratio);
          if (ratio < 4.5) failures.push(`${name} ${colour} on ${background}: ${ratio.toFixed(2)}`);
        }
      }
      console.info(`diff colours, ${theme}: worst text contrast ${worst.toFixed(2)}:1`);
      expect(failures).toEqual([]);
    });

    it(`draws the bar under changed characters at 3:1 on its background (${theme})`, () => {
      const c = diffColours[theme];
      expect(contrast(c.addedMark, c.addedText)).toBeGreaterThanOrEqual(3);
      expect(contrast(c.removedMark, c.removedText)).toBeGreaterThanOrEqual(3);
    });
  }
});
