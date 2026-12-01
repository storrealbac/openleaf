import type { App } from '@core/application';
import { EMPTY_ORGANIZATION, type ListedProject, type Organization } from '@core/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthState } from '../drive/hooks';
import { deviceView, readAgain, rekeyed } from './model';

type Remote = 'ok' | 'signed-out' | 'offline' | 'error';

export type DriveListing = 'off' | 'signed-out' | 'signing-in' | 'needs-sign-in' | 'loading' | 'ready' | 'offline' | 'failed';

interface State {
  projects: readonly ListedProject[] | null;
  organization: Organization;
  remote: Remote | null;
  storeFailed: boolean;
}

export interface ProjectListState {
  projects: readonly ListedProject[] | null;
  organization: Organization;
  drive: DriveListing;
  storeFailed: boolean;
  reload(): void;
  forget(keys: readonly string[]): void;
  refresh(): void;
}

export function useProjectList(app: App, driveEnabled: boolean): ProjectListState {
  const auth = useAuthState(app.auth);
  const signedIn = auth.status === 'signed-in';
  const [state, setState] = useState<State>({ projects: null, organization: EMPTY_ORGANIZATION, remote: null, storeFailed: false });
  const run = useRef(0);
  const [attempt, setAttempt] = useState(0);

  const reads = useRef(0);
  const refresh = useCallback(() => {
    const id = ++reads.current;
    readAgain(app).then(
      ({ organization, metas }) => {
        if (id !== reads.current) return;
        setState((s) => {
          const projects = s.projects && metas ? rekeyed(s.projects, metas, organization) : s.projects;
          return s.organization === organization && s.projects === projects ? s : { ...s, organization, projects };
        });
      },
      () => undefined,
    );
  }, [app]);

  useEffect(() => {
    const id = ++run.current;
    const current = () => id === run.current;
    setState((s) => ({ ...s, remote: null }));
    app.listProjects().then(
      (metas) => current() && setState((s) => (s.projects === null ? { ...s, projects: deviceView(metas) } : s)),
      () => undefined,
    );
    app.projects.load().then(
      (loaded) => {
        if (!current()) return;
        setState({ projects: loaded.projects, organization: loaded.organization, remote: loaded.remote, storeFailed: false });
        refresh();
      },
      () => current() && setState((s) => ({ ...s, projects: s.projects ?? [], remote: 'error', storeFailed: true })),
    );
    return () => {
      if (current()) run.current++;
    };
  }, [app, signedIn, attempt, refresh]);

  useEffect(() => app.projects.onChange(refresh), [app, refresh]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  const offline = state.remote === 'offline';
  useEffect(() => {
    if (!offline || typeof window === 'undefined') return;
    window.addEventListener('online', reload);
    return () => window.removeEventListener('online', reload);
  }, [offline, reload]);
  const forget = useCallback((keys: readonly string[]) => {
    const gone = new Set(keys);
    setState((s) => (s.projects ? { ...s, projects: s.projects.filter((p) => !gone.has(p.key)) } : s));
  }, []);

  let drive: DriveListing;
  if (!driveEnabled) drive = 'off';
  else if (auth.status === 'signing-in') drive = 'signing-in';
  else if (!signedIn) drive = 'signed-out';
  else if (state.remote === null) drive = 'loading';
  else if (state.remote === 'ok') drive = 'ready';
  else if (state.remote === 'signed-out') drive = 'needs-sign-in';
  else drive = state.remote === 'offline' ? 'offline' : 'failed';

  return { projects: state.projects, organization: state.organization, drive, storeFailed: state.storeFailed, reload, forget, refresh };
}
