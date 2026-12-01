// What the Zotero screens share: the errors they show, the key's shape, the
// libraries' labels, and the hooks that follow the device's account and the
// project's file links.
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

/** Every failure the Zotero screens can show, each with its own words and what to do. */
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
  /** busy: how long Zotero asked to wait. */
  retryAfterMs?: number;
  /** collectionGone: the collection's name as the link or the list knew it (someone's own text). */
  collection?: string;
}

/** Zotero's keys are 24 letters and digits; the adapter accepts 16 to 64 and refuses anything else before sending it. */
export const KEY_SHAPE = /^[A-Za-z0-9]{16,64}$/;

/** Checks a pasted key before anything is sent. Null when it may be sent. */
export function keyProblem(raw: string): ReferenceError | null {
  const key = raw.trim();
  if (key === '') return { kind: 'keyEmpty' };
  if (!KEY_SHAPE.test(key)) return { kind: 'keyShape' };
  return null;
}

/**
 * What a failed call means to the person, from what the port rejected with and
 * where it happened: `connect` (checking a pasted key), or a call made with the
 * device's key (`connected` says whether there is one).
 */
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

/**
 * A collection that cannot be found: is it the collection, or its whole library,
 * that is gone? One cheap request (the libraries the key can read) says which.
 * Without an answer, the collection is named.
 */
export async function whichIsGone(references: ReferenceSourcePort, libraryId: string, collection: string | null): Promise<ReferenceError> {
  if (collection === null) return { kind: 'libraryGone' };
  try {
    const libraries = await references.libraries();
    return libraries.some((l) => l.id === libraryId) ? { kind: 'collectionGone', collection } : { kind: 'libraryGone' };
  } catch {
    return { kind: 'collectionGone', collection };
  }
}

/** "Forget key": null once the key is gone from the device, else what to say. This page's own key is gone either way. */
export async function forgetKey(references: ReferenceSourcePort): Promise<ReferenceError | null> {
  try {
    await references.forget();
    return null;
  } catch {
    return { kind: 'forgetFailed' };
  }
}

/**
 * Whether "Forget key" goes with the key form: the device holds a key this page is not connected with (it could not be
 * checked, or another tab was not allowed to remove it), or the last "Forget key" here failed, whatever the device says.
 */
export async function keyHeld(references: ReferenceSourcePort, forgetFailed: boolean): Promise<boolean> {
  try {
    return (await references.remembered()) || forgetFailed;
  } catch {
    return forgetFailed;
  }
}

/** The browser says it is offline (a hint only: a failed request still says why). */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** The default file name of a new linked file. */
export const DEFAULT_BIB_PATH = 'references.bib';

export type BibPathProblem = 'invalid' | 'folder' | 'binary';

/** The path a new linked file goes to, or what is wrong with the name typed. */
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

/** A collection with its depth, in tree order (parents before children, names sorted). */
export interface CollectionRow {
  collection: ReferenceCollection;
  depth: number;
}

/** The collections of a library as a tree, flattened: each one under its parent, indented by depth. */
export function collectionTree(collections: readonly ReferenceCollection[]): CollectionRow[] {
  const ids = new Set(collections.map((c) => c.id));
  const children = new Map<string | null, ReferenceCollection[]>();
  for (const c of collections) {
    // A parent the list does not have (deleted meanwhile): shown at the top.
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
  // A cycle the service should never send: whatever is left, at the top.
  for (const c of collections) if (!seen.has(c.id)) out.push({ collection: c, depth: 0 });
  return out;
}

/** A library's label: "My library" (translated) for the user's own, its name for a group. */
export function libraryLabel(library: ReferenceLibrary, myLibrary: string): string {
  return library.kind === 'user' ? myLibrary : library.name;
}

/** Who refreshed a linked file, as said in the bar: the name, or the translated "someone not signed in". */
export function refreshedByLabel(link: FileLink, anonymous: string): string {
  return link.refreshedBy === SIGNED_OUT_AUTHOR || link.refreshedBy.trim() === '' ? anonymous : link.refreshedBy;
}

/** Shown in a list: at most this many keys, then "and n more". */
export const MAX_KEYS_SHOWN = 8;

/** The device's Zotero account, following connect, restore and forget. */
export function useReferenceAccount(references: ReferenceSourcePort): ReferenceAccount | null {
  const [account, setAccount] = useState<ReferenceAccount | null>(() => references.account());
  useEffect(() => {
    setAccount(references.account());
    return references.onAccount(setAccount);
  }, [references]);
  return account;
}

const NO_LINKS: ReadonlyMap<string, FileLink> = new Map();

/** The project's linked files, by path, following links made, refreshed and removed here or by a collaborator. */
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

/** Whether the browser says it is online, following its events. */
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
