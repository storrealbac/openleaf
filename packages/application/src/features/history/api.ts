import type { FileChange } from '@core/domain';
import type { VersionContent, VersionInfo } from '../../shared/ports/project-document';

export interface ProjectHistory {
  list(): readonly VersionInfo[];
  onChange(listener: () => void): () => void;
  read(id: string): VersionContent;
  changes(from: string | null, to: string | null): readonly FileChange[];
  create(label: string): VersionInfo;
  label(id: string, label: string | null): void;
  restore(id: string): { skipped: readonly string[] };
  restoreFile(id: string, path: string): { restored: boolean };
}

export { BEFORE_RESTORE_LABEL, SessionHistory } from './history';
export { AUTO_VERSION_MS, AutoVersions } from './auto-versions';
