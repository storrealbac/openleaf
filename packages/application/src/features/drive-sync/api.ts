import type { ProjectAccess } from '@core/domain';
import type { AuthPort } from '../../shared/ports/auth';
import type { StoredProject } from '../../shared/ports/project-store';
import type { RemoteProjectMeta, RemoteProjectStorePort } from '../../shared/ports/remote-store';
import type { ProjectStoragePorts } from '../../shared/project-storage/types';
import type { ChatPorts } from '../chat/api';

export type SyncState =
  | { status: 'local-only' }
  | { status: 'synced'; at: number }
  | { status: 'pending' }
  | { status: 'syncing' }
  | { status: 'needs-sign-in' }
  | { status: 'offline' }
  | { status: 'error'; reason: 'remote-full' | 'remote-gone' | 'other'; message: string };
export interface RemoteListing { remote: RemoteProjectMeta; localId: string | null }

export type RemoteLink = NonNullable<StoredProject['remote']>;

export interface FinalSync {
  id: string;
  state: Uint8Array;
  blobs: ReadonlyMap<string, Uint8Array>;
  link: RemoteLink;
  access: ProjectAccess | null;
  canEdit: boolean | null;
  chat?: Uint8Array | null;
  after?: Promise<void>;
}

export interface DriveSyncPorts extends ProjectStoragePorts, ChatPorts {
  remote: RemoteProjectStorePort;
  auth: AuthPort;
}

export { RemoteSync, listRemoteProjects, remoteProjectOpener, runFinalSync } from './sync';

export interface SyncedChat {
  bytes(): Uint8Array | null;
  fingerprint(): string | null;
  mergeSaved(bytes: Uint8Array | null): void;
}
