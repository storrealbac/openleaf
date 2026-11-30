/*
 * The diff's own colours, light and dark. Every colour of the editor's highlight style
 * (theme.ts, shared with LatexEditor and not changed here) and its plain text colour must
 * reach 4.5:1 (WCAG 1.4.3) on each background below; test/diff-colours.test.ts computes it.
 *
 * On light, that leaves only very pale greens and reds (a syntax colour with 5:1 on white
 * needs a background of relative luminance 0.89 or more), so the changed characters are
 * not told by a darker fill alone: they also get a 2px bar under them in a strong colour
 * (`mark`), which reads without telling the two pale shades apart.
 */

export interface DiffColours {
  /** Background of an added line, and of the changed characters in it. */
  added: string;
  addedText: string;
  /** Background of a removed line, and of the changed characters in it. */
  removed: string;
  removedText: string;
  /** The bar under changed characters, added and removed (non-text: 3:1 on its background). */
  addedMark: string;
  removedMark: string;
}

export const diffColours: Readonly<Record<'light' | 'dark', DiffColours>> = {
  light: {
    added: '#f5fef6',
    addedText: '#e6faea',
    removed: '#fff6f5',
    removedText: '#fff1f0',
    addedMark: '#15803d',
    removedMark: '#b91c1c',
  },
  dark: {
    added: '#132a19',
    addedText: '#1c3a24',
    removed: '#2e1614',
    removedText: '#3d1d1a',
    addedMark: '#86efac',
    removedMark: '#fca5a5',
  },
};

/** The backgrounds text is drawn on, for the contrast test. */
export function diffBackgrounds(c: DiffColours): readonly string[] {
  return [c.added, c.addedText, c.removed, c.removedText];
}
