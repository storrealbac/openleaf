import type { BibEntry, LabelEntry } from '@core/domain';

export interface IndexedLabel extends LabelEntry { path: string }
export interface ProjectIndex {
  labels(): readonly IndexedLabel[];
  citations(): readonly (BibEntry & { path: string })[];
  files(): readonly { path: string; kind: 'text' | 'binary' }[];
  duplicateLabels(): readonly string[];
  onChange(listener: () => void): () => void;
  ready(): boolean;
}

export { SessionIndex } from './project-index';
