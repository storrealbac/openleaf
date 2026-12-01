import { useSyncExternalStore } from 'react';

const SECOND_MS = 1_000;
const QUARTER_HOUR_MS = 15 * 60_000;

export const nearestSecond = (at: number): number => Math.round(at / SECOND_MS) * SECOND_MS;

export const quarterHour = (at: number): number => Math.floor(at / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;

const noTimer = () => () => {};
const second = () => nearestSecond(Date.now());
const quarter = () => quarterHour(Date.now());

export function useNow(): number {
  return useSyncExternalStore(noTimer, second);
}

export function useToday(): number {
  return useSyncExternalStore(noTimer, quarter);
}
