const BYTE_UNITS = [
  { unit: 'byte', size: 1 },
  { unit: 'kilobyte', size: 1e3 },
  { unit: 'megabyte', size: 1e6 },
  { unit: 'gigabyte', size: 1e9 },
] as const;

export function formatBytes(bytes: number, language: string): string {
  let pick: (typeof BYTE_UNITS)[number] = BYTE_UNITS[0];
  for (const u of BYTE_UNITS) if (Math.abs(bytes) >= u.size) pick = u;
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: pick.unit,
    unitDisplay: 'short',
    maximumFractionDigits: pick.unit === 'byte' ? 0 : 1,
  }).format(bytes / pick.size);
}

export function formatDuration(ms: number, language: string): string {
  const seconds = Math.abs(ms) >= 1000;
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: seconds ? 'second' : 'millisecond',
    unitDisplay: 'short',
    maximumFractionDigits: seconds ? 1 : 0,
  }).format(seconds ? ms / 1000 : ms);
}

const TIME_UNITS = [
  { unit: 'year', ms: 365 * 24 * 3600 * 1000 },
  { unit: 'month', ms: 30 * 24 * 3600 * 1000 },
  { unit: 'week', ms: 7 * 24 * 3600 * 1000 },
  { unit: 'day', ms: 24 * 3600 * 1000 },
  { unit: 'hour', ms: 3600 * 1000 },
  { unit: 'minute', ms: 60 * 1000 },
  { unit: 'second', ms: 1000 },
] as const;

export function formatRelativeTime(then: number, now: number, language: string): string {
  const diff = then - now;
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  for (const { unit, ms } of TIME_UNITS) {
    if (Math.abs(diff) >= ms || unit === 'second') return format.format(Math.round(diff / ms), unit);
  }
  return format.format(0, 'second');
}
