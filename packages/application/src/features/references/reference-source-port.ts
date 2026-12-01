export type BibFormat = 'bibtex' | 'biblatex';
export interface ReferenceAccount { userId: string; name: string; libraryAccess: boolean; groupAccess: 'none' | 'some' | 'all' }
export interface ReferenceLibrary { id: string; kind: 'user' | 'group'; name: string }
export interface ReferenceCollection { id: string; name: string; parentId: string | null }
export interface ReferenceSourceRef { libraryId: string; collectionId: string | null; format: BibFormat }
export interface ReferenceExport { text: string; entries: number; version: string }
export class ReferenceAuthError extends Error {}
export class ReferenceKeyRemovedError extends ReferenceAuthError {}
export class ReferenceNetworkError extends Error {}
export class ReferenceNotFoundError extends Error {}
export class ReferenceBusyError extends Error {
  readonly retryAfterMs: number;
  constructor(message: string, retryAfterMs: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}
export interface ReferenceSourcePort {
  readonly provider: 'zotero';
  connect(key: string, opts: { remember: boolean }): Promise<ReferenceAccount>;
  restore(): Promise<ReferenceAccount | null>;
  remembered(): Promise<boolean>;
  account(): ReferenceAccount | null;
  onAccount(listener: (a: ReferenceAccount | null) => void): () => void;
  forget(): Promise<void>;
  libraries(): Promise<ReferenceLibrary[]>;
  collections(libraryId: string): Promise<ReferenceCollection[]>;
  export(
    source: ReferenceSourceRef,
    opts?: { ifNewerThan?: string; signal?: AbortSignal; onProgress?(done: number, total: number | null): void },
  ): Promise<ReferenceExport | null>;
}
