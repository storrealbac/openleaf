import { describe, expect, it } from 'vitest';
import { diffBackgrounds, diffColours } from '../src/diff-view/colours';
import { editorPalettes } from '../src/theme';
import { contrast, luminance } from './contrast';

// WCAG 2.x contrast (https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio) of every text colour
// the diff draws (the editor's plain text and each colour of its highlight style) on every
// diff background, from the same constants the extensions use.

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
