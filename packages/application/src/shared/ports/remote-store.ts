import { cutName } from '@core/domain';
export interface RemoteOwner { name: string; me: boolean }
export interface RemoteProjectMeta { remoteId: string; name: string; modifiedAt: number; revision: string; sizeBytes: number; canEdit: boolean; owner?: RemoteOwner | null }
export function ownerOf(value: { owner?: unknown } | null | undefined): RemoteOwner | null {
  const o = value?.owner;
  if (typeof o !== 'object' || o === null) return null;
  const { name, me } = o as Record<string, unknown>;
  if (typeof name !== 'string' || typeof me !== 'boolean') return null;
  return { name: cutName(name, MAX_OWNER_NAME_LENGTH), me };
}
export const MAX_OWNER_NAME_LENGTH = 200;
export class RemoteAuthError extends Error {}
export class RemoteNetworkError extends Error {}
export class RemoteNotFoundError extends Error {}
export class RemoteQuotaError extends Error {}
export interface RemoteProjectStorePort {
  list(): Promise<RemoteProjectMeta[]>;
  download(remoteId: string): Promise<{ meta: RemoteProjectMeta; bytes: Uint8Array }>;
  newFileId?(): Promise<string>;
  create(name: string, bytes: Uint8Array, id?: string): Promise<RemoteProjectMeta & { existed?: boolean }>;
  update(remoteId: string, bytes: Uint8Array, expectedRevision: string): Promise<{ saved: boolean; meta: RemoteProjectMeta }>;
  rename(remoteId: string, name: string): Promise<RemoteProjectMeta>;
  trash(remoteId: string): Promise<void>;
}
