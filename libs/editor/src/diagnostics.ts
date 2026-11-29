import { setDiagnostics, type Diagnostic } from '@codemirror/lint';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { Severity } from '@core/domain';

export interface EditorDiagnostic { line: number; severity: Severity; message: string }

export interface PlacedDiagnostics {
  readonly spec: TransactionSpec;
  /** True when at least one line fell outside the document and was moved to its first or last line. */
  readonly clamped: boolean;
}

/**
 * Turns line-based diagnostics (from the compile log) into a transaction that replaces
 * the lint state. The transaction changes no text and no selection, so applying it keeps
 * the cursor, focus and scroll position.
 */
export function placeDiagnostics(state: EditorState, diagnostics: readonly EditorDiagnostic[]): PlacedDiagnostics {
  const lineCount = state.doc.lines;
  let clamped = false;
  const placed: Diagnostic[] = diagnostics.map((d) => {
    const wanted = Number.isFinite(d.line) ? Math.trunc(d.line) : 1;
    const number = Math.min(Math.max(wanted, 1), lineCount);
    if (number !== wanted) clamped = true;
    const line = state.doc.line(number);
    return { from: line.from, to: line.to, severity: d.severity, message: d.message };
  });
  return { spec: setDiagnostics(state, placed), clamped };
}
