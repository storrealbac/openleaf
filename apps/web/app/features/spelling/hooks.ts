import type { ProjectSession, ProjectSpelling, SpellingState } from '@core/application';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

export function useSpellingState(spelling: ProjectSpelling): SpellingState {
  const subscribe = useCallback((listener: () => void) => spelling.onChange(listener), [spelling]);
  return useSyncExternalStore(subscribe, () => spelling.state());
}

export function useLearnedWords(spelling: ProjectSpelling): readonly string[] {
  const subscribe = useCallback((listener: () => void) => spelling.onChange(listener), [spelling]);
  return useSyncExternalStore(subscribe, () => spelling.learned());
}

function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 200);
  return () => clearTimeout(id);
}

export const SPELLING_START_FALLBACK_MS = 3000;

export function useSpellingSwitch(session: ProjectSession, wanted: boolean): void {
  useEffect(() => {
    const spelling = session.spelling;
    if (!wanted) {
      spelling.setEnabled(false);
      return;
    }
    let cancelIdle: (() => void) | null = null;
    let stopWaiting: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = () => {
      stopWaiting?.();
      stopWaiting = null;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      cancelIdle ??= whenIdle(() => spelling.setEnabled(true));
    };
    if (session.getCompileState().status !== 'idle') start();
    else {
      stopWaiting = session.onCompileState((s) => {
        if (s.status !== 'idle') start();
      });
      timer = setTimeout(start, SPELLING_START_FALLBACK_MS);
    }
    return () => {
      stopWaiting?.();
      if (timer !== null) clearTimeout(timer);
      cancelIdle?.();
    };
  }, [session, wanted]);
}

export function useLatch(value: boolean, scope: unknown): boolean {
  const [seen, setSeen] = useState<{ scope: unknown } | null>(null);
  const latched = seen !== null && seen.scope === scope;
  useEffect(() => {
    if (value && !latched) setSeen({ scope });
  }, [value, latched, scope]);
  return value || latched;
}
