import { parsePersonalData, type PersonalData } from '@core/domain';

export type PersonalSyncChoice = 'on' | 'off' | 'declined';
export interface PersonalSyncPending {
  device: PersonalData;
  merged: PersonalData;
  account: string;
}
export interface PersonalSyncRecord {
  choice: PersonalSyncChoice;
  base: PersonalData | null;
  account: string | null;
  syncedAt: number | null;
  pending?: PersonalSyncPending;
}
export const EMPTY_PERSONAL_SYNC_RECORD: PersonalSyncRecord = Object.freeze({ choice: 'off', base: null, account: null, syncedAt: null });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parsePending(json: unknown): PersonalSyncPending | null {
  if (!isObject(json) || !isObject(json.device) || !isObject(json.merged) || typeof json.account !== 'string' || json.account === '') return null;
  return { device: parsePersonalData(json.device), merged: parsePersonalData(json.merged), account: json.account };
}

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
  update(change: (current: PersonalSyncRecord) => PersonalSyncRecord): Promise<PersonalSyncRecord>;
}
