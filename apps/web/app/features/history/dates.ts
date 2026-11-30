// Days and times of versions, in the UI language and the given time zone (the
// browser's own by default; stories fix one so screenshots do not depend on
// where they are taken).
import type { VersionInfo } from '@core/application';

export interface DayGroup {
  /** The calendar day, `YYYY-MM-DD` in the time zone. */
  day: string;
  /** "today", "yesterday", or the day written out in the language. */
  heading: { kind: 'today' | 'yesterday' } | { kind: 'date'; text: string };
  versions: readonly VersionInfo[];
}

const DAY_MS = 24 * 3600 * 1000;

function dayKey(at: number, timeZone: string | undefined): string {
  // en-CA writes a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** Versions (newest first) grouped by the day they were recorded on, newest day first. */
export function groupByDay(versions: readonly VersionInfo[], now: number, language: string, timeZone?: string): DayGroup[] {
  const today = dayKey(now, timeZone);
  const yesterday = dayKey(now - DAY_MS, timeZone);
  const long = new Intl.DateTimeFormat(language, { timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const groups: DayGroup[] = [];
  let current: { day: string; heading: DayGroup['heading']; versions: VersionInfo[] } | null = null;
  for (const v of versions) {
    const day = dayKey(v.at, timeZone);
    if (!current || current.day !== day) {
      const heading: DayGroup['heading'] = day === today ? { kind: 'today' } : day === yesterday ? { kind: 'yesterday' } : { kind: 'date', text: long.format(v.at) };
      current = { day, heading, versions: [] };
      groups.push(current);
    }
    current.versions.push(v);
  }
  return groups;
}

/** A time of day: `14:05`, `2:05 PM`. */
export function formatTime(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at);
}

/** A day and time: `29 Nov 2026, 14:05`. */
export function formatWhen(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(at);
}
