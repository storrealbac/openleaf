import { AuthCancelledError, type AuthPort, type AuthState, type ProjectSession, type SyncState } from '@core/application';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

/** The account's state. getState() returns a fresh object each call, so it is kept in state, not read on every render. */
export function useAuthState(auth: AuthPort): AuthState {
  const [state, setState] = useState<AuthState>(() => auth.getState());
  useEffect(() => {
    setState(auth.getState());
    return auth.onState(setState);
  }, [auth]);
  return state;
}

export function useSyncState(session: ProjectSession): SyncState {
  const subscribe = useCallback((onChange: () => void) => session.onSyncState(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.getSyncState());
}

/**
 * Opens the sign-in window. Call it straight from a click handler, with nothing
 * awaited before: Google's window may open only inside the user's gesture.
 * Resolves true when signed in, false when the user closed the window; rejects
 * on any other failure.
 */
export function signInFromClick(auth: AuthPort): Promise<boolean> {
  return auth.signIn().then(
    () => true,
    (error: unknown) => {
      if (error instanceof AuthCancelledError) return false;
      throw error;
    },
  );
}

/**
 * Checks Drive when the tab comes back into view or regains focus, for a
 * project linked to Drive. Never opens a sign-in window (the core never does),
 * and does nothing for a project that is only on this device.
 */
export function useSyncOnFocus(session: ProjectSession, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      if (session.getSyncState().status === 'local-only') return;
      // A run in progress is followed by one more; the core never opens a window.
      void session.syncNow();
    };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [session, enabled]);
}
