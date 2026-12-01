import { cleanColor, luminance } from './remote-cursors';

export interface ReviewColours {
  comment: string;
  commentOverlap: string;
  active: string;
  deletion: string;
  activeRing: string;
  page: string;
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

export function reviewBackgrounds(c: ReviewColours): readonly string[] {
  return [c.comment, c.commentOverlap, c.active, c.deletion];
}

const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function hex(channels: readonly number[]): string {
  return `#${channels.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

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
