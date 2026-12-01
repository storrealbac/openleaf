// What this device keeps for the sync of one person's own data (M4g, Task 6):
// whether it is on, and the base of the last sync (what the last successful
// sync wrote to Drive), with the account it was written for; and, while a sync
// writes this device, what it is writing (`pending`). On the device only
// (libs/storage-local, IndexedDB, a database of its own); never in Drive.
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
/**
 * What a sync is about to put on this device, stored before it does and taken out with the base it saves after. The
 * device's data and this record are in three databases, so no one step writes them together: a page that goes in
 * between leaves this, and the next page finishes that device write from it (see personal-sync.ts). Shareable data only.
 */
export interface PersonalSyncPending {
  /** The device's data the merge was made from. */
  device: PersonalData;
  /** The merge: what Drive holds, and the base once it is on the device. */
  merged: PersonalData;
  /** The account (email) the sync ran for. */
  account: string;
}
export interface PersonalSyncRecord {
  choice: PersonalSyncChoice;
  /** What the last successful sync wrote to Drive (shareable data only); null: no sync yet. */
  base: PersonalData | null;
  /** The account (email) the base belongs to; a base of another account is not used. Kept on this device only. */
  account: string | null;
  syncedAt: number | null;
  /** Absent: no device write was left unfinished. A release that does not know it reads the rest of the record and drops it. */
  pending?: PersonalSyncPending;
}
export const EMPTY_PERSONAL_SYNC_RECORD: PersonalSyncRecord = Object.freeze({ choice: 'off', base: null, account: null, syncedAt: null });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A stored `pending` read without trust: anything but both data and an account is none. */
function parsePending(json: unknown): PersonalSyncPending | null {
  if (!isObject(json) || !isObject(json.device) || !isObject(json.merged) || typeof json.account !== 'string' || json.account === '') return null;
  return { device: parsePersonalData(json.device), merged: parsePersonalData(json.merged), account: json.account };
}

/** A stored record read without trust (for adapters): anything unreadable becomes the empty record's value for that field. */
export function parsePersonalSyncRecord(json: unknown): PersonalSyncRecord {
  if (!isObject(json)) return EMPTY_PERSONAL_SYNC_RECORD;
  const choice = json.choice === 'on' || json.choice === 'declined' ? json.choice : 'off';
  const base = isObject(json.base) ? parsePersonalData(json.base) : null;
  const account = typeof json.account === 'string' && json.account !== '' ? json.account : null;
  const syncedAt = typeof json.syncedAt === 'number' && Number.isFinite(json.syncedAt) ? json.syncedAt : null;
  const pending = parsePending(json.pending);
  return { choice, base, account, syncedAt, ...(pending ? { pending } : {}) };
}

export interface PersonalSyncStorePort {
  load(): Promise<PersonalSyncRecord>;
  save(record: PersonalSyncRecord): Promise<void>;
  /** Reads the stored record, writes `change(record)` in the same step and answers what was written. `change` must not await. */
  update(change: (current: PersonalSyncRecord) => PersonalSyncRecord): Promise<PersonalSyncRecord>;
}
