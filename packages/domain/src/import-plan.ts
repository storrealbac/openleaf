import type { ImportPlan } from './types';

export function planImport(entries: readonly { path: string; bytes: Uint8Array }[]): ImportPlan {
  void entries;
  throw new Error('not implemented');
}
