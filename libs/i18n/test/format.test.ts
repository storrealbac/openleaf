import { describe, expect, it } from 'vitest';
import { formatBytes, formatDuration, formatRelativeTime } from '../src/format';

const now = Date.UTC(2026, 10, 29, 12, 0, 0);
const minute = 60_000;

describe('formatRelativeTime', () => {
  it('says "now" within a second', () => {
    expect(formatRelativeTime(now - 400, now, 'en')).toBe('now');
  });

  it('picks the largest whole unit', () => {
    expect(formatRelativeTime(now - 5 * minute, now, 'en')).toBe('5 minutes ago');
    expect(formatRelativeTime(now - 3 * 60 * minute, now, 'de')).toBe('vor 3 Stunden');
    expect(formatRelativeTime(now - 24 * 60 * minute, now, 'es')).toBe('ayer');
    expect(formatRelativeTime(now - 3 * 24 * 60 * minute, now, 'fr')).toBe('il y a 3 jours');
  });
});

describe('formatBytes and formatDuration', () => {
  it('uses decimal units and the language’s number format', () => {
    expect(formatBytes(0, 'en')).toBe('0 byte');
    expect(formatBytes(1_500_000_000, 'fr')).toBe('1,5\u202fGo');
  });

  it('switches from ms to s at one second', () => {
    expect(formatDuration(999, 'en')).toBe('999 ms');
    expect(formatDuration(1000, 'es')).toBe('1 s');
  });
});
