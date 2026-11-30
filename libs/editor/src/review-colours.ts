import { cleanColor, luminance } from './remote-cursors';

/*
 * The review marks' own colours, light and dark. Every text colour of the editor (theme.ts:
 * plain text, the gutter grey and each colour of the highlight style) must reach 4.5:1
 * (WCAG 1.4.3) on each background below; test/review-colours.test.ts computes it.
 *
 * On light that leaves only very pale fills (amber-700 text at 4.5:1 needs a background of
 * relative luminance 0.92 or more), so no mark is told by its fill: a comment has a dotted
 * line under it, an insertion a solid one, a deletion is struck through, and the active mark
 * has a ring. The fills only help.
 */

export interface ReviewColours {
  /** Behind commented text. */
  comment: string;
  /** Behind text two or more comments cover. */
  commentOverlap: string;
  /** Behind the active mark (the one selected in the review panel), whatever its kind. */
  active: string;
  /** Behind a deletion's removed text. */
  deletion: string;
  /** The ring around the active mark (non-text: 3:1 on the page and every background above). */
  activeRing: string;
  /** The editor's background as hex (the kit's fallback value), for markLineColour. */
  page: string;
  /** The band behind the cursor's line (theme.ts activeLine) as hex: an insertion's line can sit on it. */
  band: string;
}

export const reviewColours: Readonly<Record<'light' | 'dark', ReviewColours>> = {
  light: {
    comment: '#fefce8',
    commentOverlap: '#fef9c3',
    active: '#eef4ff',
    deletion: '#fef2f2',
    activeRing: '#1d4ed8',
    page: '#ffffff',
    band: '#f7f7f7',
  },
  dark: {
    comment: '#2a2410',
    commentOverlap: '#3a3214',
    active: '#1e2a48',
    deletion: '#2e1614',
    activeRing: '#93c5fd',
    page: '#0a0a0a',
    band: '#262626',
  },
};

/** The backgrounds text is drawn on, for the contrast test. */
export function reviewBackgrounds(c: ReviewColours): readonly string[] {
  return [c.comment, c.commentOverlap, c.active, c.deletion];
}

const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function hex(channels: readonly number[]): string {
  return `#${channels.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The author's colour as a line under (or beside) a mark: unchanged when it already reaches
 * 3:1 on the page, the cursor's line band and every review background of `theme`, else mixed towards black (light) or
 * white (dark) in small steps until it does. So a pale or a dark author colour never makes the
 * line, which is what tells the kinds apart, disappear.
 */
export function markLineColour(color: string, theme: 'light' | 'dark'): string {
  const c = reviewColours[theme];
  const backgrounds = [c.page, c.band, ...reviewBackgrounds(c)].map(luminance);
  const base = cleanColor(color);
  const channels = [1, 3, 5].map((i) => parseInt(base.slice(i, i + 2), 16));
  const target = theme === 'light' ? 0 : 255;
  for (let step = 0; step <= 20; step++) {
    const t = step / 20;
    const candidate = hex(channels.map((v) => v + (target - v) * t));
    const l = luminance(candidate);
    if (backgrounds.every((b) => ratio(l, b) >= 3)) return candidate;
  }
  return theme === 'light' ? '#000000' : '#ffffff';
}
