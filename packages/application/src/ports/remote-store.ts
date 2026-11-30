/** canEdit: this account may change the file's content (false: it was shared with this account as a viewer). */
export interface RemoteProjectMeta { remoteId: string; name: string; modifiedAt: number; revision: string; sizeBytes: number; canEdit: boolean }
export class RemoteAuthError extends Error {}      // no valid token, or the provider rejected it
export class RemoteNetworkError extends Error {}
export class RemoteNotFoundError extends Error {}  // deleted, or access removed
export class RemoteQuotaError extends Error {}     // the user's storage is full, or still rate-limited after retries
export interface RemoteProjectStorePort {
  list(): Promise<RemoteProjectMeta[]>;            // newest first
  download(remoteId: string): Promise<{ meta: RemoteProjectMeta; bytes: Uint8Array }>;
  create(name: string, bytes: Uint8Array): Promise<RemoteProjectMeta>;
  /** Writes only if the remote revision still equals expectedRevision. Otherwise changes nothing and returns the current meta. */
  update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }>;
  rename(remoteId: string, name: string): Promise<RemoteProjectMeta>;
  trash(remoteId: string): Promise<void>;
}
