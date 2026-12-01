import {
  LinkTargetChangedError,
  NotLinkedError,
  ReadOnlyProjectError,
  ReferenceAuthError,
  ReferenceBusyError,
  ReferenceKeyRemovedError,
  ReferenceNetworkError,
  ReferenceNotFoundError,
  SIGNED_OUT_AUTHOR,
  type FileLink,
  type ProjectSession,
  type ReferenceAccount,
  type ReferenceCollection,
  type ReferenceLibrary,
  type ReferenceSourcePort,
} from '@core/application';
import { normalizePath } from '@core/domain';
import { useEffect, useState } from 'react';

export type ReferenceErrorKind =
  | 'keyEmpty'
  | 'keyShape'
  | 'wrongKey'
  | 'keyForgotten'
  | 'forgetFailed'
  | 'noAccess'
  | 'noKey'
  | 'libraryGone'
  | 'collectionGone'
  | 'busy'
  | 'network'
  | 'offline'
  | 'readOnly'
  | 'notLinked'
  | 'linkTargetChanged'
  | 'other';

export interface ReferenceError {
  kind: ReferenceErrorKind;
  retryAfterMs?: number;
  collection?: string;
}

export const KEY_SHAPE = /^[A-Za-z0-9]{16,64}$/;

export function keyProblem(raw: string): ReferenceError | null {
  const key = raw.trim();
  if (key === '') return { kind: 'keyEmpty' };
  if (!KEY_SHAPE.test(key)) return { kind: 'keyShape' };
  return null;
}

export function referenceError(error: unknown, where: { connect?: boolean; connected: boolean; collection?: string | null }): ReferenceError {
  if (error instanceof ReferenceAuthError) {
    if (where.connect) return { kind: error instanceof ReferenceKeyRemovedError ? 'keyForgotten' : 'wrongKey' };
    return { kind: where.connected ? 'noAccess' : 'noKey' };
  }
  if (error instanceof ReferenceBusyError) return { kind: 'busy', retryAfterMs: error.retryAfterMs };
  if (error instanceof ReferenceNetworkError) return { kind: isOffline() ? 'offline' : 'network' };
  if (error instanceof ReferenceNotFoundError) {
    return where.collection ? { kind: 'collectionGone', collection: where.collection } : { kind: 'libraryGone' };
  }
  if (error instanceof ReadOnlyProjectError) return { kind: 'readOnly' };
  if (error instanceof NotLinkedError) return { kind: 'notLinked' };
  if (error instanceof LinkTargetChangedError) return { kind: 'linkTargetChanged' };
  return { kind: 'other' };
}

export async function whichIsGone(references: ReferenceSourcePort, libraryId: string, collection: string | null): Promise<ReferenceError> {
  if (collection === null) return { kind: 'libraryGone' };
  try {
    const libraries = await references.libraries();
    return libraries.some((l) => l.id === libraryId) ? { kind: 'collectionGone', collection } : { kind: 'libraryGone' };
  } catch {
    return { kind: 'collectionGone', collection };
  }
}

export async function forgetKey(references: ReferenceSourcePort): Promise<ReferenceError | null> {
  try {
    await references.forget();
    return null;
  } catch {
    return { kind: 'forgetFailed' };
  }
}

export async function keyHeld(references: ReferenceSourcePort, forgetFailed: boolean): Promise<boolean> {
  try {
    return (await references.remembered()) || forgetFailed;
  } catch {
    return forgetFailed;
  }
}

export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export const DEFAULT_BIB_PATH = 'references.bib';

export type BibPathProblem = 'invalid' | 'folder' | 'binary';

export function checkBibPath(raw: string, files: ReadonlyMap<string, { kind: 'text' | 'binary' }>): { path: string } | { problem: BibPathProblem; path?: string } {
  let path: string;
  try {
    path = normalizePath(raw.trim());
  } catch {
    return { problem: 'invalid' };
  }
  if (!/\.bib$/i.test(path) || path.length <= 4 || path.split('/').pop() === '.bib') return { problem: 'invalid' };
  if ([...files.keys()].some((p) => p.startsWith(`${path}/`))) return { problem: 'folder', path };
  if (files.get(path)?.kind === 'binary') return { problem: 'binary', path };
  return { path };
}

export interface CollectionRow {
  collection: ReferenceCollection;
  depth: number;
}

export function collectionTree(collections: readonly ReferenceCollection[]): CollectionRow[] {
  const ids = new Set(collections.map((c) => c.id));
  const children = new Map<string | null, ReferenceCollection[]>();
  for (const c of collections) {
    const parent = c.parentId !== null && ids.has(c.parentId) ? c.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(c);
    children.set(parent, list);
  }
  const out: CollectionRow[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    const list = [...(children.get(parent) ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    for (const c of list) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push({ collection: c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const c of collections) if (!seen.has(c.id)) out.push({ collection: c, depth: 0 });
  return out;
}

export function libraryLabel(library: ReferenceLibrary, myLibrary: string): string {
  return library.kind === 'user' ? myLibrary : library.name;
}

export function refreshedByLabel(link: FileLink, anonymous: string): string {
  return link.refreshedBy === SIGNED_OUT_AUTHOR || link.refreshedBy.trim() === '' ? anonymous : link.refreshedBy;
}

export const MAX_KEYS_SHOWN = 8;

export function useReferenceAccount(references: ReferenceSourcePort): ReferenceAccount | null {
  const [account, setAccount] = useState<ReferenceAccount | null>(() => references.account());
  useEffect(() => {
    setAccount(references.account());
    return references.onAccount(setAccount);
  }, [references]);
  return account;
}

const NO_LINKS: ReadonlyMap<string, FileLink> = new Map();

export function useFileLinks(session: ProjectSession | null): ReadonlyMap<string, FileLink> {
  const [links, setLinks] = useState<ReadonlyMap<string, FileLink>>(() => session?.references.links() ?? NO_LINKS);
  useEffect(() => {
    if (!session) {
      setLinks(NO_LINKS);
      return;
    }
    setLinks(session.references.links());
    return session.references.onChange(() => setLinks(session.references.links()));
  }, [session]);
  return links;
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => !isOffline());
  useEffect(() => {
    const update = () => setOnline(!isOffline());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}
