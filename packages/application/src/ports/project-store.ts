export interface ProjectMeta { id: string; name: string; updatedAt: number; sizeBytes: number }
export interface StoredProject {
  meta: ProjectMeta;
  state: Uint8Array;                              // ProjectDocument.encode()
  blobs: ReadonlyMap<string, Uint8Array>;         // binary file contents by sha256 hex
  aux: ReadonlyMap<string, Uint8Array>;           // aux files carried between compiles
  prefetch: readonly string[];
}
export interface ProjectStorePort {
  list(): Promise<ProjectMeta[]>;                 // newest first
  load(id: string): Promise<StoredProject | null>;
  save(project: StoredProject): Promise<void>;    // upsert by meta.id
  remove(id: string): Promise<void>;
}
