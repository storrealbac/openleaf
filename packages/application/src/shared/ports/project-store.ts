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
  /**
   * When the person last chose where this project is saved ("Save to Google Drive", "Save as a new file", "Keep on
   * this device"), by this device's clock (ms). Where two writers' links differ, the one chosen last stays, whichever
   * was saved last: a writer merges what it finds stored, or wrote over. An urgent save (page hide) writes before it
   * can know: an older session's puts its own link over the choice until it merges, and for good when its page goes
   * before that and no session that knows the choice saves later. Absent (read as 0): not chosen since the field
   * exists; a version from before it drops it when it saves.
   */
  linkChosenAt?: number;
  /**
   * The record's write counter, as `load` read it: every save changes it. A
   * record saved without one (before the counter existed, or by a tab of such
   * a version) loads with uncountedWrites(meta.updatedAt); ignored by `save`
   * (the store sets it). Optional so that an adapter without one still fits.
   */
  writes?: number;
}

/**
 * What stands for the write counter of a record that has none: made from the
 * time of its save, so that it names that save and no later one of the same
 * version, and negative, so that no counter is ever equal to it.
 */
export function uncountedWrites(updatedAt: unknown): number {
  return typeof updatedAt === 'number' && updatedAt > 0 ? -updatedAt : 0;
}

/**
 * A save that names the write counter its writer last read (`load`) or wrote
 * (a `saved` result). Two writers of one record (two tabs, a tab and the
 * dashboard) each put the whole record, so a save from a writer that has not
 * seen the other's must not replace it.
 */
export interface SaveCheck {
  writes: number;
  /**
   * Write at once, without waiting to compare (a save at page hide, when no
   * later task may run): the write is issued before `save` returns, whatever
   * the counter. The result then gives back the record it replaced, so a
   * writer that is still running merges it in and saves again.
   *
   * It goes before every checked save that still waits to compare: the page
   * may go before that one's comparison is answered, and it would take an
   * urgent save behind it with it. The checked save then compares after it.
   * One of the same `writer` is in the urgent save already (its content is
   * the later one) and is not written again: it answers `saved` with the
   * counter the urgent save wrote when its own comparison would have matched
   * the record the urgent save replaced, else `changed` (or `gone`). One of
   * another writer finds the record changed, merges it and saves again; one
   * of another project is simply written after it.
   */
  urgent?: boolean;
  /**
   * Who saves: one value per session, given with every save of it. A writer
   * whose urgent save does not hold what its checked saves hold gives none.
   */
  writer?: symbol;
}

export type SaveResult =
  /**
   * Written; `writes` is the record's counter now. `overwritten` (urgent saves
   * only): the record this save replaced when its counter was not the one
   * named, without its blobs: they stay stored, and `load` gives them with
   * this save's, until a later checked save that does not carry them drops
   * them, so the writer loads to merge them in; null when there was no record
   * (the save put it back); absent when the counter matched.
   */
  | { status: 'saved'; writes: number; overwritten?: StoredProject | null }
  /** Nothing written: another writer saved since; `writes` is its counter. */
  | { status: 'changed'; writes: number }
  /** Nothing written: the record was removed. */
  | { status: 'gone' };

/**
 * What a checked save that named `writes` answers when an urgent save of its writer went before it (see SaveCheck):
 * `replaced` is the counter of the record the urgent save replaced (null: there was none), `written` the one it wrote.
 */
export function supersededAnswer(writes: number, replaced: number | null, written: number): SaveResult {
  if (replaced === null) return { status: 'gone' };
  return { status: replaced === writes ? 'saved' : 'changed', writes: written };
}

export interface ProjectStorePort {
  list(): Promise<ProjectMeta[]>;                 // newest first
  load(id: string): Promise<StoredProject | null>;
  /**
   * Upsert by meta.id. Saves of one project take effect in the order they were
   * called, even when an earlier one has not settled yet. Without `check` the
   * save always writes. With one, the record is compared and written in one
   * step: only when its counter is still `check.writes` (or at once, when
   * urgent). An adapter from before the counter resolves with nothing and
   * always writes.
   */
  save(project: StoredProject, check?: SaveCheck): Promise<SaveResult | void>;
  /**
   * Saves a new project linked to a remote file, unless another record is linked to that file already: compared and
   * written in one step, so two tabs that download one file at once end with one record. Resolves with the id of the
   * record that holds the link: the project's own when it was saved, else the other's (the newest), and then nothing
   * was written. Optional: without it a caller lists and saves in two steps.
   */
  addLinked?(project: StoredProject): Promise<string>;
  /**
   * Resolves with what the listing would have shown of the record it removed (its link above all: one stored since the
   * caller listed the device), and with nothing when there was none. An adapter from before that resolves with nothing.
   */
  remove(id: string): Promise<ProjectMeta | void>;
  /**
   * M4i: how far this device has read a project's chat (the last message read,
   * by id and time); null when never. Kept on this device only: never in the
   * project, never sent.
   */
  readMark(id: string): Promise<{ id: string; at: number } | null>;
  setReadMark(id: string, mark: { id: string; at: number }): Promise<void>;
}
