import type { AuthPort } from '../../shared/ports/auth';
import type { OrganizationPort } from '../project-list/organization-port';
import type { PersonalWordsPort } from '../spelling/personal-words-port';
import type { PersonalRemotePort } from './personal-remote-port';
import type { PersonalSyncStorePort } from './personal-sync-store-port';

export type PersonalSyncStatus = 'off' | 'syncing' | 'synced' | 'offline' | 'declined' | 'error';
export interface PersonalSyncState { status: PersonalSyncStatus; syncedAt: number | null; reason?: 'newer-app' | 'remote-full' | 'other-account' | 'other'; asking?: true }
export interface PersonalSync {
  state(): PersonalSyncState;
  onChange(listener: () => void): () => void;
  turnOn(): Promise<void>;
  turnOff(): void;
}

export interface PersonalSyncPorts {
  auth: AuthPort;
  now(): number;
  personalWords: PersonalWordsPort;
  organization: OrganizationPort;
  personalRemote: PersonalRemotePort | null;
  personalSyncStore: PersonalSyncStorePort;
}

export { AppPersonalSync } from './personal-sync';
