import { isRecord } from './http';

const FILE_ID = /^[A-Za-z0-9_-]{1,200}$/;

export interface OpenWithState {
  fileId: string;
  userId: string | null;
}

export function parseOpenWithState(search: string): OpenWithState | null {
  let raw: string | null;
  try {
    raw = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search).get('state');
  } catch {
    return null;
  }
  if (raw === null || raw === '') return null;
  let state: unknown;
  try {
    state = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(state) || state['action'] !== 'open') return null;
  const ids = state['ids'];
  if (!Array.isArray(ids) || ids.length === 0) return null;
  const [first] = ids as unknown[];
  if (typeof first !== 'string' || !FILE_ID.test(first)) return null;
  const userId = state['userId'];
  if (userId !== undefined && typeof userId !== 'string') return null;
  return { fileId: first, userId: userId ?? null };
}
