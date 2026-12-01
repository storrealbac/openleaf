import { AuthCancelledError, type AuthPort, type AuthState, type CollabState, type ProjectRole, type ProjectSession, type SyncState } from '@core/application';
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

export function useCollabState(session: ProjectSession): CollabState {
  const subscribe = useCallback((onChange: () => void) => session.onCollabState(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.getCollabState());
}

/**
 * This account's role in the project. Read again on every collaboration and Drive
 * state event: a remote answer (canEdit) can turn an editor into a viewer.
 */
export function useRole(session: ProjectSession): ProjectRole {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const offCollab = session.onCollabState(onChange);
      const offSync = session.onSyncState(onChange);
      return () => {
        offCollab();
        offSync();
      };
    },
    [session],
  );
  return useSyncExternalStore(subscribe, () => session.getRole());
}

/**
 * Props for a control that may open the sign-in window: when the pointer reaches
 * it or focus lands on it, Google's script is loaded ahead of the click, so the
 * window can open inside the click itself.
 */
export function prepareSignIn(auth: AuthPort): { onPointerEnter(): void; onFocus(): void } {
  const prepare = () => auth.prepare();
  return { onPointerEnter: prepare, onFocus: prepare };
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
 * Checks Drive when the tab comes back into view, regains focus or the browser
 * is back online (without waiting for the next retry), for a project linked to Drive. Never opens a sign-in window (the core never does),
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
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [session, enabled]);
}
