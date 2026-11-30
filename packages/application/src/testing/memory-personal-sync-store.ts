import { personalDataDocument } from '@core/domain';
import { EMPTY_PERSONAL_SYNC_RECORD, parsePersonalSyncRecord, type PersonalSyncRecord, type PersonalSyncStorePort } from '../ports/personal-sync-store';

/*
 * PersonalSyncStorePort in memory (M4g, Task 6): one record per device, stored
 * as plain data (tests may plant anything in `record`) and read back through
 * parsePersonalSyncRecord, as the real adapter (libs/storage-local) does. It
 * passes personalSyncStoreContract.
 */
export class MemoryPersonalSyncStore implements PersonalSyncStorePort {
  /** The stored record as the browser would keep it; null: none saved. */
  record: unknown = null;
  /** Saves that reached the store, for tests. */
  saves = 0;
  /** While set, save() rejects with it (and stores nothing). */
  failSaves: Error | null = null;

  load(): Promise<PersonalSyncRecord> {
    return Promise.resolve(this.record === null ? EMPTY_PERSONAL_SYNC_RECORD : parsePersonalSyncRecord(this.record));
  }

  save(record: PersonalSyncRecord): Promise<void> {
    if (this.failSaves) return Promise.reject(this.failSaves);
    this.record = JSON.parse(JSON.stringify({ ...record, base: record.base ? personalDataDocument(record.base) : null })) as unknown;
    this.saves++;
    return Promise.resolve();
  }
}
