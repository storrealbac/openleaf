// What the project-index slice shows the rest of the application: the session's labels, citations and files.
// @core/application re-exports it from src/index.ts.
import type { BibEntry, LabelEntry } from '@core/domain';

/**
 * The project index (M4e): every label, bibliography entry and file of the
 * project, for completion. Read from memory; kept current by scanning only the
 * file that changed, after a pause. See project-index.ts.
 *
 * Each list is the same array object while nothing changed (for
 * useSyncExternalStore), and never throws. Keys and contexts are text other
 * people wrote: plain text only, already cut (scanLatex in @core/domain).
 */
export interface IndexedLabel extends LabelEntry { path: string }
export interface ProjectIndex {
  labels(): readonly IndexedLabel[];                                   // every text file, in file then line order
  citations(): readonly (BibEntry & { path: string })[];               // the same data as references.entries()
  files(): readonly { path: string; kind: 'text' | 'binary' }[];
  duplicateLabels(): readonly string[];
  onChange(listener: () => void): () => void;                          // after a pause in the edits, here or from a collaborator
  /** The first build is done (until then the lists hold what is known so far); onChange fires once when it is. */
  ready(): boolean;
}
