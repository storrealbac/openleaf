import type { BibEntry, BibKeyReport } from '@core/domain';
import type { FileLink } from '../../shared/ports/project-document';
import type { ReferenceSourceRef } from './reference-source-port';

export interface LinkTarget { id: string; link: FileLink | null }

export interface ProjectReferences {
  links(): ReadonlyMap<string, FileLink>;
  onChange(listener: () => void): () => void;
  link(path: string, source: ReferenceSourceRef, names: { library: string; collection: string | null }, opts?: { signal?: AbortSignal; onProgress?(done: number, total: number | null): void; confirmed?: LinkTarget | null }): Promise<{ entries: number; keys: BibKeyReport }>;
  refresh(path: string, opts?: { signal?: AbortSignal; onProgress?(done: number, total: number | null): void }): Promise<{ status: 'unchanged' } | { status: 'updated'; entries: number; keys: BibKeyReport }>;
  unlink(path: string): void;
  entries(): readonly (BibEntry & { path: string })[];
}

export { SessionReferences } from './references';
