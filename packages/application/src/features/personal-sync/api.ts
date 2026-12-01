// What the personal sync slice shows the rest of the application: App.personalSync and the members of Ports it uses.
// @core/application re-exports PersonalSync, PersonalSyncState and PersonalSyncStatus from src/index.ts.
import type { AuthPort } from '../../shared/ports/auth';
import type { OrganizationPort } from '../project-list/organization-port';
import type { PersonalWordsPort } from '../spelling/personal-words-port';
import type { PersonalRemotePort } from './personal-remote-port';
import type { PersonalSyncStorePort } from './personal-sync-store-port';

/**
 * One person's own data (the organization of the project list and the personal words) kept in the app's hidden folder
 * in their Google Drive and merged with this device's. See personal-sync.ts.
 *
 * - off: this device does not sync (its choice, remembered on the device).
 * - syncing: a sync runs (or is about to, right after sign-in).
 * - synced: the last sync succeeded, at syncedAt.
 * - offline: signed out, the sign-in expired, or Drive unreachable: the device keeps working; the next chance syncs.
 * - declined: the permission was declined (or taken back); nothing asks again until turnOn().
 * - error: reason 'newer-app' (Drive holds a document of a newer version of the app: left alone, not overwritten),
 *   'remote-full' (Drive is full), 'other-account' (turnOn's window was answered by another Google account than the one
 *   signed in: nothing was turned on, and the signed-in account is as it was), 'other' (also: turnOn's window could not open).
 * The same object while nothing changed (for useSyncExternalStore).
 *
 * `asking`, with any status: Google's window, opened by turnOn(), is open (absent otherwise). Kept here and not by the
 * switch that was pressed, which may be gone from the screen before the window is.
 */
export type PersonalSyncStatus = 'off' | 'syncing' | 'synced' | 'offline' | 'declined' | 'error';
export interface PersonalSyncState { status: PersonalSyncStatus; syncedAt: number | null; reason?: 'newer-app' | 'remote-full' | 'other-account' | 'other'; asking?: true }
export interface PersonalSync {
  state(): PersonalSyncState;
  onChange(listener: () => void): () => void;
  turnOn(): Promise<void>;    // from a user's action: asks for the permission, then merges and writes. Never rejects
  turnOff(): void;            // this device stops syncing; nothing is deleted anywhere
}

/** The members of the composition's Ports (src/index.ts) the personal sync uses: the same shapes, required as there. */
export interface PersonalSyncPorts {
  auth: AuthPort;
  now(): number;
  personalWords: PersonalWordsPort;
  organization: OrganizationPort;
  personalRemote: PersonalRemotePort | null;
  personalSyncStore: PersonalSyncStorePort;
}
