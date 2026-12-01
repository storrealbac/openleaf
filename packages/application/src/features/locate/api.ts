// What the locate slice shows the rest of the application: the session's source-to-PDF lookup.
// @core/application re-exports it from src/index.ts.
import type { PdfBox } from '@core/domain';

/**
 * Source to PDF and back (M4d), from the SyncTeX data of the compile whose PDF
 * is shown. Read after the compile's result is shown, in slices; see
 * locate.ts. Lines are 1-based, columns 0-based, PDF places in
 * points from the bottom left of a 1-based page.
 */
export interface ProjectLocate {
  available(): boolean;                                                    // the last compile left SyncTeX data and it was read
  onChange(listener: () => void): () => void;                              // it became available, or changed with a new compile
  toPdf(path: string, line: number, column?: number): PdfBox | null;       // path: a project file
  toSource(page: number, x: number, y: number): { path: string; line: number; column: number | null } | null;   // null also when the place is in a file outside the project (a class or package file)
}
