import type { Diagnostic } from '@core/domain';

export type CompileState =
  | { status: 'idle' }
  | { status: 'loading-engine'; loadedBytes: number; totalBytes: number | null; pdf: Uint8Array | null }
  | { status: 'compiling'; pass: number; pdf: Uint8Array | null }
  | { status: 'stopped'; pdf: Uint8Array | null; pdfFresh: boolean }
  | { status: 'done'; outcome: 'ok' | 'latex-error' | 'no-main-file' | 'network-error'; pdf: Uint8Array | null;
      pdfFresh: boolean;
      synctex: Uint8Array | null; diagnostics: readonly Diagnostic[]; log: string; passes: number; ms: number;
      appPartMissing?: true };
export interface CompileChoices { stopOnFirstError: boolean; draft: boolean }

export { COMPILE_DEBOUNCE_MS, SessionCompile, mainFileOf, readUnencodable, unencodableMessage } from './session-compile';
