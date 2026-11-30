// Public API of @core/application: what the UI calls. The interfaces below are
// fixed by the plan's "Contracts". createApp is implemented in use-cases/.
import type { Diagnostic } from '@core/domain';
import type { ArchivePort } from './ports/archive';
import type { CompilerPort } from './ports/compiler';
import type { CryptoPort } from './ports/crypto';
import type { ProjectDocument, ProjectDocumentPort } from './ports/project-document';
import type { ProjectMeta, ProjectStorePort } from './ports/project-store';

export * from './ports/index';
export { createApp } from './use-cases/create-app';
export { readUnencodable, unencodableMessage } from './use-cases/project-session';

export interface Ports { compiler: CompilerPort; store: ProjectStorePort; documents: ProjectDocumentPort; archive: ArchivePort; crypto: CryptoPort; newId(): string; now(): number }
export interface App {
  listProjects(): Promise<ProjectMeta[]>;
  createProject(name: string): Promise<string>;                       // blank project with a main.tex
  importZip(name: string, zip: Uint8Array): Promise<{ id: string; skipped: readonly string[] }>;
  removeProject(id: string): Promise<void>;
  openProject(id: string): Promise<ProjectSession>;
}
export type CompileState =
  | { status: 'idle' }
  | { status: 'loading-engine'; loadedBytes: number; totalBytes: number | null }
  | { status: 'compiling'; pass: number; pdf: Uint8Array | null }
  | { status: 'done'; outcome: 'ok' | 'latex-error' | 'no-main-file' | 'network-error'; pdf: Uint8Array | null; synctex: Uint8Array | null; diagnostics: readonly Diagnostic[]; log: string; passes: number; ms: number };
export type SaveState =
  | { status: 'saved' }
  | { status: 'unsaved' }
  | { status: 'saving' }
  | { status: 'error'; reason: 'storage-full' | 'other'; message: string };
export interface ProjectSession {
  readonly id: string;
  readonly document: ProjectDocument;
  getCompileState(): CompileState;
  onCompileState(listener: (s: CompileState) => void): () => void;
  getSaveState(): SaveState;
  onSaveState(listener: (s: SaveState) => void): () => void;
  addBinary(path: string, bytes: Uint8Array): Promise<void>;
  readBinary(path: string): Uint8Array;
  exportZip(): Promise<Uint8Array>;
  setAutoCompile(on: boolean): void;
  compileNow(): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}
