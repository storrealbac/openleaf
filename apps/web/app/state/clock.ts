import { useSyncExternalStore } from 'react';

/*
 * The clock of the texts that name a moment by its distance from now ("5 minutes ago", "yesterday"). Each render
 * reads it again and nothing else does: such a text changes when its component draws again, never on a timer.
 *
 * React asks for the value more than once around a render and draws again when two answers differ, so the clock
 * moves in steps that leave the texts as they are.
 */

const SECOND_MS = 1_000;
const QUARTER_HOUR_MS = 15 * 60_000;

/** The nearest second, the smallest unit a relative time shows. Half a second behind at most: a moment recorded just now is never ahead of it. */
export const nearestSecond = (at: number): number => Math.round(at / SECOND_MS) * SECOND_MS;

/** The start of the quarter hour. In every time zone a day begins on one, so both are on the same day. */
export const quarterHour = (at: number): number => Math.floor(at / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;

const noTimer = () => () => {};
const second = () => nearestSecond(Date.now());
const quarter = () => quarterHour(Date.now());

/** The time as of this render, for a relative time. */
export function useNow(): number {
  return useSyncExternalStore(noTimer, second);
}

/** A time of the present day as of this render, for texts that only depend on the day. The same value for a quarter of an hour, so it can be a dependency. */
export function useToday(): number {
  return useSyncExternalStore(noTimer, quarter);
}
