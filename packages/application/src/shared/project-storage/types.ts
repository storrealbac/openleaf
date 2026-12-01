// The types of the stored formats' owner: the members of the composition's Ports that reading and writing a stored
// project or a project file needs, and what a project file holds. @core/application re-exports ProjectFileContent
// from src/index.ts.
import type { ProjectAccess } from '@core/domain';
import type { ArchivePort } from '../ports/archive';
import type { CryptoPort } from '../ports/crypto';
import type { ProjectDocumentPort } from '../ports/project-document';
import type { ProjectStorePort } from '../ports/project-store';

/** The members of Ports (src/index.ts) that importing, storing and encoding a project use: the same shapes, required as there. */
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
  access: ProjectAccess | null;      // file `.project/access.json`; absent means null
  chat: Uint8Array | null;           // file `.project/chat.bin` as it is (M4i); absent means null
}
