import type { FormatState } from '@lib/editor';
import { useCallback, useSyncExternalStore } from 'react';

/*
 * What the formatting toolbar shows as pressed (M4h): each editor reports the state at its
 * selection through `onFormatState`, which the editor calls during its own update. The state is
 * only stored there; listeners hear of it in a microtask, after the update, so no React state is
 * set (and no prop of the editor changes) inside CodeMirror's update.
 */
export class FormatStates {
  private readonly states = new Map<string, FormatState>();
  private readonly listeners = new Set<() => void>();
  private queued = false;

  /** The editor of `path` reports its state (from inside its update). */
  report(path: string, state: FormatState): void {
    this.states.set(path, state);
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      for (const l of [...this.listeners]) l();
    });
  }

  /** The last state of `path`'s editor; the same object while it has not changed. */
  get(path: string | null): FormatState | null {
    return path === null ? null : (this.states.get(path) ?? null);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** The state at the cursor of `path`'s editor, drawn again when it changes. */
export function useFormatState(states: FormatStates, path: string | null): FormatState | null {
  const get = useCallback(() => states.get(path), [states, path]);
  return useSyncExternalStore(states.subscribe, get, get);
}
