import type { App } from '@core/application';
import { EMPTY_ORGANIZATION, type ListedProject, type Organization } from '@core/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthState } from '../drive/hooks';
import { deviceView, readAgain, rekeyed } from './model';

type Remote = 'ok' | 'signed-out' | 'offline' | 'error';

/** What the list shows about Drive's listing (the list's `data-status`, which the end-to-end tests read). */
export type DriveListing = 'off' | 'signed-out' | 'signing-in' | 'needs-sign-in' | 'loading' | 'ready' | 'offline' | 'failed';

interface State {
  /** Null until the device's projects are read. */
  projects: readonly ListedProject[] | null;
  organization: Organization;
  /** Null while a load() is on its way. */
  remote: Remote | null;
  /** The device's store could not be read. */
  storeFailed: boolean;
}

export interface ProjectListState {
  projects: readonly ListedProject[] | null;
  organization: Organization;
  drive: DriveListing;
  storeFailed: boolean;
  /** Everything again, Drive's listing included (after a project changed here: renamed, saved to Drive, imported). */
  reload(): void;
  /** Rows that are gone (deleted or left), without asking Drive again. */
  forget(keys: readonly string[]): void;
  /** Reads the organization and the keys of the rows again (no request to Drive). */
  refresh(): void;
}

/**
 * The dashboard's data: App.projects.load() once per visit and once per sign-in,
 * the device's own projects first so the list draws while Drive answers, and the
 * organization and the rows' keys again whenever projects.onChange says so (an edit
 * here, or in another tab: no polling) and when the tab is shown again. That never
 * lists Drive again: tags, archive and trash send nothing to Drive.
 */
export function useProjectList(app: App, driveEnabled: boolean): ProjectListState {
  const auth = useAuthState(app.auth);
  const signedIn = auth.status === 'signed-in';
  const [state, setState] = useState<State>({ projects: null, organization: EMPTY_ORGANIZATION, remote: null, storeFailed: false });
  const run = useRef(0);
  const [attempt, setAttempt] = useState(0);

  /** The reads of refresh() started so far: only the newest one's answer is shown (it read last). */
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
    // The device's projects at once (a few milliseconds), unless a fuller list is already shown.
    app.listProjects().then(
      (metas) => current() && setState((s) => (s.projects === null ? { ...s, projects: deviceView(metas) } : s)),
      () => undefined,
    );
    app.projects.load().then(
      (loaded) => {
        if (!current()) return;
        setState({ projects: loaded.projects, organization: loaded.organization, remote: loaded.remote, storeFailed: false });
        // What changed while Drive answered; and no answer of a read that began before these rows is shown over them.
        refresh();
      },
      () => current() && setState((s) => ({ ...s, projects: s.projects ?? [], remote: 'error', storeFailed: true })),
    );
    return () => {
      // A later run (or leaving the page) makes this one's answers stale.
      if (current()) run.current++;
    };
  }, [app, signedIn, attempt, refresh]);

  useEffect(() => app.projects.onChange(refresh), [app, refresh]);

  // Saved to Drive in another tab while this one was hidden: nothing is told when no tag or flag moved.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  // Drive was unreachable: the list is read again as soon as the browser is back online, without a click.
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
