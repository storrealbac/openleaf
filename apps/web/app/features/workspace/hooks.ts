import type { CompileState, DocEntry, ProjectDocument, ProjectSession, ProjectSettings } from '@core/application';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { CompilerMonitor } from '../../composition/instrumented';
import { CompileStatsCounter, type CompileStats } from './model';

export function useCompileState(session: ProjectSession): CompileState {
  const subscribe = useCallback((onChange: () => void) => session.onCompileState(onChange), [session]);
  return useSyncExternalStore(subscribe, () => session.getCompileState());
}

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

export interface FileListing {
  readonly files: ReadonlyMap<string, DocEntry>;
  readonly ids: ReadonlyMap<string, string>;
}

export function fileList(document: ProjectDocument): FileListing {
  return { files: document.listFiles(), ids: document.fileIds() };
}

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

export type { CompileStats } from './model';

export function useCompileStats(session: ProjectSession, monitor: CompilerMonitor, since = 0): CompileStats | null {
  const [stats, setStats] = useState<CompileStats | null>(null);
  const [counter] = useState(() => new CompileStatsCounter(setStats));
  useEffect(() => counter.watch(session, monitor, since), [counter, session, monitor, since]);
  return stats;
}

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
