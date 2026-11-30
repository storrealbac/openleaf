// The messages between the page and a spell check worker. One worker holds one language.
import type { SpellAssets } from './assets';

export type ToWorker =
  | { type: 'load'; assets: SpellAssets }
  | { type: 'check'; id: number; words: readonly string[] }
  | { type: 'suggest'; id: number; word: string };

export type FromWorker =
  | { type: 'progress'; loaded: number; total: number | null }
  | { type: 'ready' }
  | { type: 'failed'; message: string }
  | { type: 'answer'; id: number; value: boolean[] | string[] }
  | { type: 'error'; id: number; message: string };
