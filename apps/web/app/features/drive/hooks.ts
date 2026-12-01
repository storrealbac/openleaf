import { AuthCancelledError, type AuthPort, type AuthState, type CollabState, type ProjectRole, type ProjectSession, type SyncState } from '@core/application';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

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

export function prepareSignIn(auth: AuthPort): { onPointerEnter(): void; onFocus(): void } {
  const prepare = () => auth.prepare();
  return { onPointerEnter: prepare, onFocus: prepare };
}

export function signInFromClick(auth: AuthPort): Promise<boolean> {
  return auth.signIn().then(
    () => true,
    (error: unknown) => {
      if (error instanceof AuthCancelledError) return false;
      throw error;
    },
  );
}

export function useSyncOnFocus(session: ProjectSession, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      if (session.getSyncState().status === 'local-only') return;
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
