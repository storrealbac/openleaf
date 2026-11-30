export interface ProjectMeta { id: string; name: string; updatedAt: number; sizeBytes: number }
export interface StoredProject {
  meta: ProjectMeta;
  state: Uint8Array;                              // ProjectDocument.encode()
  blobs: ReadonlyMap<string, Uint8Array>;         // binary file contents by sha256 hex
  aux: ReadonlyMap<string, Uint8Array>;           // aux files carried between compiles
  prefetch: readonly string[];
  /** The Drive file this project is saved to, and what was last synced. Null for a project that only lives on this device. */
  remote: { remoteId: string; revision: string; syncedAt: number; syncedFingerprint: string } | null;
}
export interface ProjectStorePort {
  list(): Promise<ProjectMeta[]>;                 // newest first
  load(id: string): Promise<StoredProject | null>;
  /**
   * Upsert by meta.id. Saves of one project take effect in the order they were
   * called, even when an earlier one has not settled yet: the last call wins.
   */
  save(project: StoredProject): Promise<void>;
  remove(id: string): Promise<void>;
}
