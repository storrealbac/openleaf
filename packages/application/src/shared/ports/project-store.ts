import type { ProjectAccess } from '@core/domain';
import type { RemoteOwner } from './remote-store';
export interface ProjectMeta { id: string; name: string; updatedAt: number; sizeBytes: number; remoteId: string | null; owner?: RemoteOwner | null; canEdit?: boolean }
export interface StoredProject {
  meta: ProjectMeta;
  state: Uint8Array;
  blobs: ReadonlyMap<string, Uint8Array>;
  aux: ReadonlyMap<string, Uint8Array>;
  prefetch: readonly string[];
  remote: { remoteId: string; revision: string; syncedAt: number; syncedFingerprint: string; canEdit: boolean; owner?: RemoteOwner | null } | null;
  access: ProjectAccess | null;
  compile: { stopOnFirstError: boolean; draft: boolean };
  chat?: Uint8Array | null;
  linkChosenAt?: number;
  writes?: number;
}

export function uncountedWrites(updatedAt: unknown): number {
  return typeof updatedAt === 'number' && updatedAt > 0 ? -updatedAt : 0;
}

export interface SaveCheck {
  writes: number;
  urgent?: boolean;
  writer?: symbol;
}

export type SaveResult =
  | { status: 'saved'; writes: number; overwritten?: StoredProject | null }
  | { status: 'changed'; writes: number }
  | { status: 'gone' };

export function supersededAnswer(writes: number, replaced: number | null, written: number): SaveResult {
  if (replaced === null) return { status: 'gone' };
  return { status: replaced === writes ? 'saved' : 'changed', writes: written };
}

export interface ProjectStorePort {
  list(): Promise<ProjectMeta[]>;
  load(id: string): Promise<StoredProject | null>;
  save(project: StoredProject, check?: SaveCheck): Promise<SaveResult | void>;
  addLinked?(project: StoredProject): Promise<string>;
  remove(id: string): Promise<ProjectMeta | void>;
  readMark(id: string): Promise<{ id: string; at: number } | null>;
  setReadMark(id: string, mark: { id: string; at: number }): Promise<void>;
}
