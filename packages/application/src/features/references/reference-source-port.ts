// A reference manager the user's own account lives in (Zotero), read from the browser.
// Plan: docs/superpowers/plans/2026-11-30-m4c-zotero.md. The key the user pastes is a
// credential: an adapter keeps it in memory, on the device only when asked to remember
// it, and never in a URL, a log or an error message.
export type BibFormat = 'bibtex' | 'biblatex';
export interface ReferenceAccount { userId: string; name: string; libraryAccess: boolean; groupAccess: 'none' | 'some' | 'all' }
/** `id` is opaque outside the adapter. */
export interface ReferenceLibrary { id: string; kind: 'user' | 'group'; name: string }
export interface ReferenceCollection { id: string; name: string; parentId: string | null }
export interface ReferenceSourceRef { libraryId: string; collectionId: string | null; format: BibFormat }
/** `version`: the library's, for the next "did anything change". */
export interface ReferenceExport { text: string; entries: number; version: string }
/** No key, a wrong key, or a key without access to what was asked. */
export class ReferenceAuthError extends Error {}
/** The key was forgotten (here or in another page of this device) or replaced by another while the call ran: nothing is wrong with it. */
export class ReferenceKeyRemovedError extends ReferenceAuthError {}
export class ReferenceNetworkError extends Error {}
/** The library or the collection no longer exists. */
export class ReferenceNotFoundError extends Error {}
/** The service asked for a wait longer than the adapter will sit out. */
export class ReferenceBusyError extends Error {
  readonly retryAfterMs: number;
  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}
export interface ReferenceSourcePort {
  readonly provider: 'zotero';
  /** Checks the key with the service and keeps it for this page. With `remember`, also keeps it on this device until forget(). */
  connect(key: string, opts: { remember: boolean }): Promise<ReferenceAccount>;
  /** The account of a key remembered on this device, or null. One request when there is one; none when there is not. */
  restore(): Promise<ReferenceAccount | null>;
  /** Whether this device holds a remembered key: also one a restore could not check, and one a forget() could not remove. Sends nothing. */
  remembered(): Promise<boolean>;
  account(): ReferenceAccount | null;
  onAccount(listener: (a: ReferenceAccount | null) => void): () => void;
  /**
   * Removes the key from memory and from this device, also with no account. Rejects when the device does not let the
   * remembered key go: it is out of memory all the same, the other pages are told, and the call can be made again. Every other open page of the device drops its key too and ends what
   * it has in flight with one: a connect being checked rejects with ReferenceKeyRemovedError, a restore resolves null.
   * A page is told a moment later, and the telling names no key: a key connected elsewhere in that moment is dropped from
   * that page as well (a remembered one is back at the next restore). When in doubt the forget wins: pasting a key again
   * costs less than a forgotten key that lives on.
   */
  forget(): Promise<void>;
  /** The user's own library first, then groups by name. */
  libraries(): Promise<ReferenceLibrary[]>;
  collections(libraryId: string): Promise<ReferenceCollection[]>;
  /** A whole library or one collection as one `.bib` text. With `ifNewerThan`, resolves null when nothing changed since that version. */
  export(
    source: ReferenceSourceRef,
    opts?: { ifNewerThan?: string; signal?: AbortSignal; onProgress?(done: number, total: number | null): void },
  ): Promise<ReferenceExport | null>;
}
