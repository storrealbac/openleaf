import type { EngineKind, TextEncoding } from '@core/domain';
/** A text file's `encoding` is how it is written out (compile, export); documents saved before encodings existed hold UTF-8. */
export type DocEntry = { kind: 'text'; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
export interface ProjectSettings { name: string; mainFile: string; engine: EngineKind }
export interface VersionInfo { id: string; at: number; label: string | null }
export type VersionFile = { kind: 'text'; text: string; encoding: TextEncoding } | { kind: 'binary'; hash: string; size: number };
export interface VersionContent { settings: ProjectSettings; files: ReadonlyMap<string, VersionFile> }
export class DifferentProjectError extends Error {}
export interface ProjectDocument {
  listFiles(): ReadonlyMap<string, DocEntry>;
  readText(path: string): string;
  /** Creates the file, or replaces its text and encoding. `encoding` defaults to 'utf-8'. */
  createText(path: string, text: string, encoding?: TextEncoding): void;
  setBinary(path: string, hash: string, size: number): void;
  rename(from: string, to: string): void;    // a file, or a folder prefix
  remove(path: string): void;                // a file, or a folder prefix
  getSettings(): ProjectSettings;
  setSettings(patch: Partial<ProjectSettings>): void;
  onChange(listener: (e: { paths: ReadonlySet<string>; settings: boolean }) => void): () => void;
  encode(): Uint8Array;
  destroy(): void;
  listVersions(): readonly VersionInfo[];                  // oldest first
  createVersion(at: number, label?: string): VersionInfo;  // records the current state. With no label and no change since the last version, returns that version
  labelVersion(id: string, label: string | null): void;
  readVersion(id: string): VersionContent;
  restoreVersion(id: string): void;                        // makes files and settings equal to that version, as new changes
  merge(state: Uint8Array): void;                          // merges another encoded state of the same project and fires onChange. Throws DifferentProjectError otherwise
  referencedHashes(): ReadonlySet<string>;                 // binary hashes used by the current files or by any labelled version
}
export interface ProjectDocumentPort {
  create(settings: ProjectSettings): ProjectDocument;
  decode(state: Uint8Array): ProjectDocument;
}
