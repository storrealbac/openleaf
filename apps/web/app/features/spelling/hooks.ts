import type { ProjectSession, ProjectSpelling, SpellingState } from '@core/application';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/** The spell check's state (status, language, progress), drawn again when it changes. */
export function useSpellingState(spelling: ProjectSpelling): SpellingState {
  const subscribe = useCallback((listener: () => void) => spelling.onChange(listener), [spelling]);
  return useSyncExternalStore(subscribe, () => spelling.state());
}

/** This person's own words ("My words"), sorted; drawn again when they change, here or in another tab. */
export function useLearnedWords(spelling: ProjectSpelling): readonly string[] {
  const subscribe = useCallback((listener: () => void) => spelling.onChange(listener), [spelling]);
  return useSyncExternalStore(subscribe, () => spelling.learned());
}

/** Runs `run` when the browser has nothing else to do (or soon, where it cannot say). */
function whenIdle(run: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 200);
  return () => clearTimeout(id);
}

/** How long the switch waits for the first compile to start before it loads the checker anyway. */
export const SPELLING_START_FALLBACK_MS = 3000;

/**
 * Drives the session's spell check from this device's switch.
 *
 * `wanted`: the switch is on and an editor of a LaTeX file can be checked. Off (the switch, or
 * no such editor yet): setEnabled(false) at once, so nothing is loaded. On: setEnabled(true),
 * but only after the first compile has started (or SPELLING_START_FALLBACK_MS passed without
 * one) and then when the browser is idle, so the engine and the dictionary are fetched after
 * the editor is shown and out of the way of the first compile.
 */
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

/** True from the first render where `value` is true, for as long as `scope` is the same. */
export function useLatch(value: boolean, scope: unknown): boolean {
  const [seen, setSeen] = useState<{ scope: unknown } | null>(null);
  const latched = seen !== null && seen.scope === scope;
  useEffect(() => {
    if (value && !latched) setSeen({ scope });
  }, [value, latched, scope]);
  return value || latched;
}
