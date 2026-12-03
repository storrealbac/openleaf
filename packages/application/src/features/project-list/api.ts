import type { ListedProject, Organization } from '@core/domain';
import type { AuthPort } from '../../shared/ports/auth';
import type { RemoteProjectStorePort } from '../../shared/ports/remote-store';
import type { ProjectStoragePorts } from '../../shared/project-storage/types';
import type { FinalSync } from '../drive-sync/api';
import type { OrganizationPort } from './organization-port';

export interface ProjectList {
  load(): Promise<{ projects: readonly ListedProject[]; organization: Organization; remote: 'ok' | 'signed-out' | 'offline' | 'error' }>;
  onChange(listener: () => void): () => void;
  organize(change: (current: Organization) => Organization): Promise<void>;
  rename(key: string, name: string): Promise<void>;
  copy(key: string, name: string): Promise<string>;
  deleteOrLeave(key: string): Promise<'deleted' | 'left'>;
  exportZip(key: string): Promise<{ name: string; bytes: Uint8Array }>;
}

export interface ProjectListPorts extends ProjectStoragePorts {
  organization: OrganizationPort;
  remote: RemoteProjectStorePort;
  auth: AuthPort;
}

export type FinalDriveSync = (last: FinalSync) => Promise<void>;

export { AppProjectList, copyProjectKey, moveProjectKey, rejoinProject } from './project-list';
