// What this device keeps for the sync of one person's own data (M4g, Task 6):
// whether it is on, and the base of the last sync (what the last successful
// sync wrote to Drive), with the account it was written for. On the device
// only (libs/storage-local, IndexedDB, a database of its own); never in Drive.
//
// load() hands back a record that is always usable: a record it cannot read
// loads as EMPTY_PERSONAL_SYNC_RECORD (off, no base), and the base goes
// through parsePersonalData (@core/domain). save() replaces the record in one
// step. update() reads the record as stored now and writes what `change` makes
// of it, in one step (one IndexedDB readwrite transaction): no save of another
// tab can land between the read and the write.
//
// Every tab of the browser shares the record, so a tab reads it again before
// each decision instead of trusting its own copy: a choice another tab stored
// ('off', 'declined') wins, and a sync stores its base with update(), keeping
// whatever choice is stored.
import { parsePersonalData, type PersonalData } from '@core/domain';

/** 'declined': the user turned it on and then declined the permission (or took it back); nothing asks again until turnOn. */
export type PersonalSyncChoice = 'on' | 'off' | 'declined';
export interface PersonalSyncRecord {
  choice: PersonalSyncChoice;
  /** What the last successful sync wrote to Drive (shareable data only); null: no sync yet. */
  base: PersonalData | null;
  /** The account (email) the base belongs to; a base of another account is not used. Kept on this device only. */
  account: string | null;
  syncedAt: number | null;
}
export const EMPTY_PERSONAL_SYNC_RECORD: PersonalSyncRecord = Object.freeze({ choice: 'off', base: null, account: null, syncedAt: null });

/** A stored record read without trust (for adapters): anything unreadable becomes the empty record's value for that field. */
export function parsePersonalSyncRecord(json: unknown): PersonalSyncRecord {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return EMPTY_PERSONAL_SYNC_RECORD;
  const v = json as Record<string, unknown>;
  const choice = v.choice === 'on' || v.choice === 'declined' ? v.choice : 'off';
  const base = typeof v.base === 'object' && v.base !== null && !Array.isArray(v.base) ? parsePersonalData(v.base) : null;
  const account = typeof v.account === 'string' && v.account !== '' ? v.account : null;
  const syncedAt = typeof v.syncedAt === 'number' && Number.isFinite(v.syncedAt) ? v.syncedAt : null;
  return { choice, base, account, syncedAt };
}

export interface PersonalSyncStorePort {
  load(): Promise<PersonalSyncRecord>;
  save(record: PersonalSyncRecord): Promise<void>;
  /** Reads the stored record, writes `change(record)` in the same step and answers what was written. `change` must not await. */
  update(change: (current: PersonalSyncRecord) => PersonalSyncRecord): Promise<PersonalSyncRecord>;
}
