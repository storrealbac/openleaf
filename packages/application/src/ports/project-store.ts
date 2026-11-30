import type { ProjectAccess } from '@core/domain';
import type { RemoteOwner } from './remote-store';
/**
 * remoteId: the `remote.remoteId` of the project as last saved, or null when it
 * is not linked, so a listing tells which projects are in Drive without loading
 * them. The store derives it from `remote` on every save: a caller's
 * `meta.remoteId` that differs is ignored, `remote` wins. A record saved before
 * this field existed lists the id of its stored link, or null when it has none.
 *
 * M4g: `owner` and `canEdit` are derived the same way, from `remote.owner` and
 * `remote.canEdit` (null and true when not linked), so the project list tells
 * whose a project is without loading it, offline too. Optional only so that an
 * adapter written before M4g still type-checks: readers treat an absent owner
 * as null and an absent canEdit as true.
 */
export interface ProjectMeta { id: string; name: string; updatedAt: number; sizeBytes: number; remoteId: string | null; owner?: RemoteOwner | null; canEdit?: boolean }
export interface StoredProject {
  meta: ProjectMeta;
  state: Uint8Array;                              // ProjectDocument.encode()
  blobs: ReadonlyMap<string, Uint8Array>;         // binary file contents by sha256 hex
  aux: ReadonlyMap<string, Uint8Array>;           // aux files carried between compiles
  prefetch: readonly string[];
  /**
   * The Drive file this project is saved to, and what was last synced. Null for a project that only lives on this device.
   * canEdit: what the remote said the last time it was read; true for a project this device created.
   * owner (M4g): who owns the Drive file, as last known (kept when a later answer does not say); this account for a
   * project this device put in Drive. A link saved before M4g loads with null. Optional for the same reason as above.
   */
  remote: { remoteId: string; revision: string; syncedAt: number; syncedFingerprint: string; canEdit: boolean; owner?: RemoteOwner | null } | null;
  /** The project's access list (room, room key, editors' keys), as last read from or written to its file. Null when sharing is off; a record saved before M3b has none, which loads as null. */
  access: ProjectAccess | null;
  /**
   * The compile choices of this device for this project (M4d): never in the
   * shared document, never uploaded. A record saved before this field existed
   * loads with both false.
   */
  compile: { stopOnFirstError: boolean; draft: boolean };
  /**
   * M4i: the chat, as written into the project file's `.project/chat.bin`
   * (ChatDocument.encode(), or a part this version could not read, kept byte
   * for byte). Null when the project has no chat. Optional only so that an
   * adapter written before M4i still type-checks: a record without it loads as
   * null, and readers treat an absent field as null.
   */
  chat?: Uint8Array | null;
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
  /**
   * M4i: how far this device has read a project's chat (the last message read,
   * by id and time); null when never. Kept on this device only: never in the
   * project, never sent. Optional until the adapters have it: without them a
   * mark lasts as long as the app.
   */
  readMark?(id: string): Promise<{ id: string; at: number } | null>;
  setReadMark?(id: string, mark: { id: string; at: number }): Promise<void>;
}
