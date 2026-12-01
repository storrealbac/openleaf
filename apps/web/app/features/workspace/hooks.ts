import type { CompileState, DocEntry, ProjectDocument, ProjectSession, ProjectSettings } from '@core/application';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CompilerMonitor } from '../../composition/instrumented';

export function useCompileState(session: ProjectSession): CompileState {
  const subscribe = useCallback((onChange: () => void) => session.onCompileState(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.getCompileState());
}

/** The document's file list, updated on every change that touches paths. */
export function useFiles(document: ProjectDocument): ReadonlyMap<string, DocEntry> {
  const [list, setList] = useState(() => fileList(document));
  useEffect(() => {
    setList(fileList(document));
    return document.onChange((e) => {
      if (e.paths.size === 0) return;
      setList((previous) => nextFileList(previous, document));
    });
  }, [document]);
  return list.files;
}

/** The file list, and the id of the record behind each path. */
export interface FileListing {
  readonly files: ReadonlyMap<string, DocEntry>;
  readonly ids: ReadonlyMap<string, string>;
}

export function fileList(document: ProjectDocument): FileListing {
  return { files: document.listFiles(), ids: document.fileIds() };
}

/**
 * The file list after a change. Text edits change no entry: `previous` itself is
 * kept, so nothing re-renders. Another record at a path (the file deleted and made
 * again, restored from history, or made apart on another copy) gives new maps even
 * when the entries look the same, so the editor shown for that path is bound again.
 */
export function nextFileList(previous: FileListing, document: ProjectDocument): FileListing {
  const next = fileList(document);
  const sameFiles = next.files.size === previous.files.size && [...next.files].every(([p, entry]) => sameEntry(previous.files.get(p), entry));
  const sameIds = next.ids.size === previous.ids.size && [...next.ids].every(([p, id]) => previous.ids.get(p) === id);
  return sameFiles && sameIds ? previous : next;
}

function sameEntry(a: DocEntry | undefined, b: DocEntry): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === 'text') return b.kind === 'text' && a.encoding === b.encoding;
  return b.kind === 'binary' && a.hash === b.hash && a.size === b.size;
}

export function useSettings(document: ProjectDocument): ProjectSettings {
  const [settings, setSettings] = useState(() => document.getSettings());
  useEffect(() => {
    setSettings(document.getSettings());
    return document.onChange((e) => {
      if (e.settings) setSettings(document.getSettings());
    });
  }, [document]);
  return settings;
}

/** TeX Live downloads of the latest compile, as the compiler monitor saw them. */
export interface CompileStats {
  treeFetches: number;
  runs: number;
}

/**
 * Sums `treeFetches` over the runs of each compile. A compile starts when the
 * state becomes `compiling` pass 1; its stats are final when it is `done`.
 */
export function useCompileStats(session: ProjectSession, monitor: CompilerMonitor): CompileStats | null {
  const [stats, setStats] = useState<CompileStats | null>(null);
  const current = useRef<CompileStats>({ treeFetches: 0, runs: 0 });
  useEffect(() => {
    const offRun = monitor.onRun((run) => {
      current.current = { treeFetches: current.current.treeFetches + run.treeFetches, runs: current.current.runs + 1 };
    });
    const offState = session.onCompileState((s) => {
      if (s.status === 'compiling' && s.pass === 1) current.current = { treeFetches: 0, runs: 0 };
      if (s.status === 'done' && s.outcome !== 'no-main-file') setStats(current.current);
    });
    return () => {
      offRun();
      offState();
    };
  }, [session, monitor]);
  return stats;
}

/** How many compiles finished since the session opened here (for the end-to-end tests: `data-compiles`). */
export function useFinishedCompiles(session: ProjectSession): number {
  const [count, setCount] = useState(() => (session.getCompileState().status === 'done' ? 1 : 0));
  useEffect(
    () =>
      session.onCompileState((s) => {
        if (s.status === 'done') setCount((n) => n + 1);
      }),
    [session],
  );
  return count;
}
