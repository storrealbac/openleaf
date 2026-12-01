import type { VersionInfo } from '@core/application';

export interface DayGroup {
  day: string;
  heading: { kind: 'today' | 'yesterday' } | { kind: 'date'; text: string };
  versions: readonly VersionInfo[];
}

const DAY_MS = 24 * 3600 * 1000;

function dayKey(at: number, timeZone: string | undefined): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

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

export function formatTime(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { timeZone, timeStyle: 'short' }).format(at);
}

export function formatWhen(at: number, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(at);
}
