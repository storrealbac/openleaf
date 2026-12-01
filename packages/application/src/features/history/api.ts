// What the history slice shows the rest of the application: the session's named and automatic versions.
// @core/application re-exports it from src/index.ts.
import type { FileChange } from '@core/domain';
import type { VersionContent, VersionInfo } from '../../shared/ports/project-document';

export interface ProjectHistory {
  list(): readonly VersionInfo[];                                   // newest first; reads no version's content
  onChange(listener: () => void): () => void;                       // a version was added or renamed, here, by a collaborator, or by a merge from Drive
  read(id: string): VersionContent;
  changes(from: string | null, to: string | null): readonly FileChange[];   // null: the first empty state for `from`, the project as it is now for `to`
  create(label: string): VersionInfo;                               // editors only. A named version of the project now
  label(id: string, label: string | null): void;                    // editors only
  restore(id: string): { skipped: readonly string[] };              // editors only. skipped: binary files whose old content this device does not hold
  restoreFile(id: string, path: string): { restored: boolean };     // editors only. false when it is such a binary file
}
