// The steps of the interface's clock (app/state/clock.ts) do not change the texts drawn from it.
import { formatRelativeTime } from '@lib/i18n';
import { describe, expect, it } from 'vitest';
import { dayKey } from '../app/features/chat/model';
import { nearestSecond, quarterHour } from '../app/state/clock';

const T = Date.UTC(2026, 11, 1, 12, 0, 0);

describe('the clock of relative times', () => {
  it('a moment shown as soon as it is recorded is "now", never in the future', () => {
    for (let ms = 0; ms < 1_000; ms++) expect(formatRelativeTime(T + ms, nearestSecond(T + ms), 'en'), String(ms)).toBe('now');
  });

  it('is half a second from the time at most', () => {
    for (let ms = 0; ms < 3_000; ms += 7) expect(Math.abs(nearestSecond(T + ms) - (T + ms))).toBeLessThanOrEqual(500);
  });
});

describe('the clock of days', () => {
  it('stays on the day of the time, and a day before it on the day before, in every time zone', () => {
    const zones = ['UTC', 'America/Santiago', 'Asia/Kolkata', 'Asia/Kathmandu', 'Australia/Eucla', 'Pacific/Chatham', 'Pacific/Kiritimati', 'Australia/Lord_Howe'];
    const DAY = 24 * 3_600_000;
    for (const zone of zones) {
      for (let at = T; at < T + DAY; at += 7 * 60_000 + 13) {
        expect(dayKey(quarterHour(at), zone), `${zone} ${at}`).toBe(dayKey(at, zone));
        expect(dayKey(quarterHour(at) - DAY, zone), `${zone} ${at}`).toBe(dayKey(at - DAY, zone));
      }
    }
  });
});
