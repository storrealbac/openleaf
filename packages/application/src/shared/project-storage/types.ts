import type { ProjectAccess } from '@core/domain';
import type { ArchivePort } from '../ports/archive';
import type { CryptoPort } from '../ports/crypto';
import type { ProjectDocumentPort } from '../ports/project-document';
import type { ProjectStorePort } from '../ports/project-store';

export interface ProjectStoragePorts {
  store: ProjectStorePort;
  documents: ProjectDocumentPort;
  archive: ArchivePort;
  crypto: CryptoPort;
  newId(): string;
  now(): number;
}

export interface ProjectFileContent {
  state: Uint8Array;
  blobs: ReadonlyMap<string, Uint8Array>;
  access: ProjectAccess | null;
  chat: Uint8Array | null;
}
