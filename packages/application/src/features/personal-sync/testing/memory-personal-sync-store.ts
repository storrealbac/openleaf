import { personalDataDocument } from '@core/domain';
import { EMPTY_PERSONAL_SYNC_RECORD, parsePersonalSyncRecord, type PersonalSyncRecord, type PersonalSyncStorePort } from '../personal-sync-store-port';

export class MemoryPersonalSyncStore implements PersonalSyncStorePort {
  record: unknown = null;
  saves = 0;
  failSaves: Error | null = null;

  load(): Promise<PersonalSyncRecord> {
    return Promise.resolve(this.record === null ? EMPTY_PERSONAL_SYNC_RECORD : parsePersonalSyncRecord(this.record));
  }

  save(record: PersonalSyncRecord): Promise<void> {
    if (this.failSaves) return Promise.reject(this.failSaves);
    this.put(record);
    return Promise.resolve();
  }

  update(change: (current: PersonalSyncRecord) => PersonalSyncRecord): Promise<PersonalSyncRecord> {
    if (this.failSaves) return Promise.reject(this.failSaves);
    const current = this.record === null ? EMPTY_PERSONAL_SYNC_RECORD : parsePersonalSyncRecord(this.record);
    let next: PersonalSyncRecord;
    try {
      next = change(current);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.put(next);
    return Promise.resolve(parsePersonalSyncRecord(this.record));
  }

  private put(record: PersonalSyncRecord): void {
    this.record = JSON.parse(JSON.stringify({ ...record, base: record.base ? personalDataDocument(record.base) : null })) as unknown;
    this.saves++;
  }
}
