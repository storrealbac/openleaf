import { cutName } from '@core/domain';
/**
 * canEdit: this account may change the file's content (false: it was shared with this account as a viewer).
 * owner (M4g): who owns the file, as Drive says (`owners[0].displayName`, `ownedByMe`); `me` true when this account does.
 * Null when Drive did not say. Optional only so that an adapter written before M4g still type-checks: readers treat
 * absent as null (RemoteOwner, ownerOf).
 */
export interface RemoteOwner { name: string; me: boolean }
export interface RemoteProjectMeta { remoteId: string; name: string; modifiedAt: number; revision: string; sizeBytes: number; canEdit: boolean; owner?: RemoteOwner | null }
/** The owner a meta or a stored link names: null when absent or not one; the name cut to MAX_OWNER_NAME_LENGTH. */
export function ownerOf(value: { owner?: unknown } | null | undefined): RemoteOwner | null {
  const o = value?.owner;
  if (typeof o !== 'object' || o === null) return null;
  const { name, me } = o as Record<string, unknown>;
  if (typeof name !== 'string' || typeof me !== 'boolean') return null;
  return { name: cutName(name, MAX_OWNER_NAME_LENGTH), me };
}
/** An owner's name is text another person chose: cut to this many UTF-16 code units. */
export const MAX_OWNER_NAME_LENGTH = 200;
export class RemoteAuthError extends Error {}      // no valid token, or the provider rejected it
export class RemoteNetworkError extends Error {}
export class RemoteNotFoundError extends Error {}  // deleted, or access removed
export class RemoteQuotaError extends Error {}     // the user's storage is full, or still rate-limited after retries
/**
 * Each call belongs to the account signed in when it starts: once that account signs out, or another one signs in, the
 * rest of the call rejects with RemoteAuthError and nothing more is sent (holdAccount). A new token of the same account
 * goes on with it. SharingPort and PersonalRemotePort follow the same rule.
 */
export interface RemoteProjectStorePort {
  list(): Promise<RemoteProjectMeta[]>;            // newest first
  download(remoteId: string): Promise<{ meta: RemoteProjectMeta; bytes: Uint8Array }>;
  /**
   * A new id for a file this account is about to create, so that a create whose answer is lost can be repeated: see
   * `create`. Good for one file of this account. Optional: an adapter without it lets the remote choose the id.
   */
  newFileId?(): Promise<string>;
  /**
   * Makes a file. `id` (from newFileId): the file gets that id, and when one with it exists already (an earlier create
   * whose answer was lost) nothing is written and that file is given back with `existed` true. Its content is then not
   * `bytes` but what the earlier create wrote, or what was saved into it since. RemoteNotFoundError when that file is
   * not there any more (in the trash, for one): its id makes no file again.
   */
  create(name: string, bytes: Uint8Array, id?: string): Promise<RemoteProjectMeta & { existed?: boolean }>;
  /**
   * Writes only if the remote revision still equals expectedRevision. Otherwise changes nothing and returns the current
   * meta. RemoteNotFoundError when the file is not there any more, and also when this account may only read it now
   * (the provider answers both the same way): `list` tells which. So for rename.
   */
  update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }>;
  rename(remoteId: string, name: string): Promise<RemoteProjectMeta>;
  /**
   * Moves the file to Drive's trash (`files.update` with `trashed: true`; never a delete for good), from which Drive
   * removes it after 30 days. RemoteNotFoundError when it is not there any more; RemoteAuthError when this account
   * may not trash it (only the owner may), changing nothing.
   */
  trash(remoteId: string): Promise<void>;
}
