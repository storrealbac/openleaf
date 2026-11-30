import { describe, expect, it } from 'vitest';
import { editorPalettes } from '../src/theme';
import { contrast } from './contrast';

// The editor's own backgrounds: the page and the band behind the cursor's line (shown only
// for a caret with no selection, so a selection never sits on it). Every text colour of the
// editor (plain text, the gutter grey, each highlight colour) must reach 4.5:1 on both.

describe('editor colours', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`gives every text colour 4.5:1 on the page and on the cursor's line band (${theme})`, () => {
      const p = editorPalettes[theme];
      const texts = { foreground: p.foreground, mutedForeground: p.mutedForeground, ...p.syntax };
      const failures: string[] = [];
      const worst: Record<string, number> = {};
      for (const [where, background] of [
        ['page', p.background],
        ['band', p.activeLine],
      ] as const) {
        worst[where] = Infinity;
        for (const [name, colour] of Object.entries(texts)) {
          const ratio = contrast(colour, background);
          worst[where] = Math.min(worst[where] ?? Infinity, ratio);
          if (ratio < 4.5) failures.push(`${name} ${colour} on the ${where} ${background}: ${ratio.toFixed(2)}`);
        }
      }
      const selection = Math.min(...Object.values(texts).map((c) => contrast(c, p.selection)));
      console.info(
        `editor colours, ${theme}: worst on page ${worst['page']?.toFixed(2)}:1, on band ${worst['band']?.toFixed(2)}:1, on a selection ${selection.toFixed(2)}:1`,
      );
      expect(failures).toEqual([]);
    });
  }
});
