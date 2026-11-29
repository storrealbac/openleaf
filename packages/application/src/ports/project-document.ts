import type { EngineKind } from '@core/domain';
export type DocEntry = { kind: 'text' } | { kind: 'binary'; hash: string; size: number };
export interface ProjectSettings { name: string; mainFile: string; engine: EngineKind }
export interface ProjectDocument {
  listFiles(): ReadonlyMap<string, DocEntry>;
  readText(path: string): string;
  createText(path: string, text: string): void;
  setBinary(path: string, hash: string, size: number): void;
  rename(from: string, to: string): void;    // a file, or a folder prefix
  remove(path: string): void;                // a file, or a folder prefix
  getSettings(): ProjectSettings;
  setSettings(patch: Partial<ProjectSettings>): void;
  onChange(listener: (e: { paths: ReadonlySet<string>; settings: boolean }) => void): () => void;
  encode(): Uint8Array;
  destroy(): void;
}
export interface ProjectDocumentPort {
  create(settings: ProjectSettings): ProjectDocument;
  decode(state: Uint8Array): ProjectDocument;
}
