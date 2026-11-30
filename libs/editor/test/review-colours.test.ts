import { PRESENCE_COLORS } from '@core/domain';
import { describe, expect, it } from 'vitest';
import { markLineColour, reviewBackgrounds, reviewColours } from '../src/review-colours';
import { editorPalettes } from '../src/theme';
import { contrast, luminance } from './contrast';

// Every text colour the editor draws (its plain text, the gutter grey and each colour of its
// highlight style) must reach 4.5:1 (WCAG 1.4.3) on every background the review marks add,
// and the lines that tell the marks apart 3:1 (WCAG 1.4.11), computed from the same
// constants the extension uses.

describe('review mark colours', () => {
  for (const theme of ['light', 'dark'] as const) {
    const c = reviewColours[theme];
    const p = editorPalettes[theme];

    it(`gives every text colour 4.5:1 on every review background (${theme})`, () => {
      const texts = { foreground: p.foreground, mutedForeground: p.mutedForeground, ...p.syntax };
      const failures: string[] = [];
      let worst = Infinity;
      for (const background of reviewBackgrounds(c)) {
        for (const [name, colour] of Object.entries(texts)) {
          const ratio = contrast(colour, background);
          worst = Math.min(worst, ratio);
          if (ratio < 4.5) failures.push(`${name} ${colour} on ${background}: ${ratio.toFixed(2)}`);
        }
      }
      console.info(`review colours, ${theme}: worst text contrast ${worst.toFixed(2)}:1`);
      expect(failures).toEqual([]);
    });

    it(`knows the editor background and the cursor's line band it is drawn on (${theme})`, () => {
      expect(luminance(c.page)).toBeCloseTo(luminance(p.background), 2);
      expect(luminance(c.band)).toBeCloseTo(luminance(p.activeLine), 2);
    });

    it(`draws the active mark's ring at 3:1 on the page and every review background (${theme})`, () => {
      for (const background of [c.page, c.band, ...reviewBackgrounds(c)]) {
        expect(contrast(c.activeRing, background), background).toBeGreaterThanOrEqual(3);
      }
    });

    it(`makes any author colour a 3:1 line on the page and every review background (${theme})`, () => {
      for (const colour of [...PRESENCE_COLORS, '#ffffff', '#000000', '#ffd43b', '#868e96', '#0a0a0a']) {
        const line = markLineColour(colour, theme);
        expect(line).toMatch(/^#[0-9a-f]{6}$/);
        // An insertion has no fill: on the cursor's line its underline sits on the band.
        for (const background of [c.page, c.band, ...reviewBackgrounds(c)]) {
          expect(contrast(line, background), `${colour} -> ${line} on ${background}`).toBeGreaterThanOrEqual(3);
        }
      }
    });
  }

  it('keeps an author colour that already reads, so authors stay told apart', () => {
    expect(markLineColour('#1c7ed6', 'light')).toBe('#1c7ed6');
    expect(markLineColour('#fcd34d', 'dark')).toBe('#fcd34d');
  });
});
