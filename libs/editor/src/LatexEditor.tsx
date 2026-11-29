import type { Extension } from '@codemirror/state';
import type { Severity } from '@core/domain';
import type { JSX } from 'react';

export interface EditorDiagnostic { line: number; severity: Severity; message: string }
export interface EditorApi { revealLine(line: number): void; focus(): void }
export interface LatexEditorProps {
  binding?: Extension;          // supplies the document content, for example a Yjs binding
  initialText?: string;         // used when there is no binding
  diagnostics: readonly EditorDiagnostic[];
  readOnly?: boolean;
  theme: 'light' | 'dark';
  onReady?(api: EditorApi): void;
}

/** Scaffold placeholder. Task 5 implements it on CodeMirror 6. */
export function LatexEditor(props: LatexEditorProps): JSX.Element {
  return <div data-slot="latex-editor" data-theme={props.theme} className="h-full w-full" />;
}
