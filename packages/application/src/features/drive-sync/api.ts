// What the Drive sync slice shows the rest of the application: the session's sync state, the app's remote listing,
// a session's last run, and the members of Ports it uses. @core/application re-exports SyncState and RemoteListing
// from src/index.ts.
import type { ProjectAccess } from '@core/domain';
import type { AuthPort } from '../../shared/ports/auth';
import type { StoredProject } from '../../shared/ports/project-store';
import type { RemoteProjectMeta, RemoteProjectStorePort } from '../../shared/ports/remote-store';
import type { ProjectStoragePorts } from '../../shared/project-storage/types';
import type { ChatPorts } from '../chat/api';

export type SyncState =
  | { status: 'local-only' }
  | { status: 'synced'; at: number }
  | { status: 'pending' }          // local changes not uploaded yet
  | { status: 'syncing' }
  | { status: 'needs-sign-in' }
  | { status: 'offline' }
  | { status: 'error'; reason: 'remote-full' | 'remote-gone' | 'other'; message: string };
export interface RemoteListing { remote: RemoteProjectMeta; localId: string | null }   // localId when the project is already on this device

export type RemoteLink = NonNullable<StoredProject['remote']>;

/** What a closing session hands over for its last run. */
export interface FinalSync {
  id: string;
  state: Uint8Array;
  blobs: ReadonlyMap<string, Uint8Array>;
  link: RemoteLink;
  access: ProjectAccess | null;
  canEdit: boolean | null;
  /** M4i: the chat part as the session last held it (absent: none). */
  chat?: Uint8Array | null;
  /** The session's run that was on its way as it closed: its write, if it lands, must not land after this run's. Never rejects. */
  after?: Promise<void>;
}

/** The members of the composition's Ports (src/index.ts) the Drive sync uses: the same shapes, required as there. */
export interface DriveSyncPorts extends ProjectStoragePorts, ChatPorts {
  remote: RemoteProjectStorePort;
  auth: AuthPort;
}
