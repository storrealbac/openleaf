import type { FormatState } from '@lib/editor';
import { useCallback, useSyncExternalStore } from 'react';

export class FormatStates {
  private readonly states = new Map<string, FormatState>();
  private readonly listeners = new Set<() => void>();
  private queued = false;

  report(path: string, state: FormatState): void {
    this.states.set(path, state);
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      for (const l of [...this.listeners]) l();
    });
  }

  get(path: string | null): FormatState | null {
    return path === null ? null : (this.states.get(path) ?? null);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export function useFormatState(states: FormatStates, path: string | null): FormatState | null {
  const get = useCallback(() => states.get(path), [states, path]);
  return useSyncExternalStore(states.subscribe, get, get);
}
