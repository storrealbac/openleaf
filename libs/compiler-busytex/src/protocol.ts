import type { Tool } from '@core/domain';

export interface WorkerConfig {
  version: string;
  busytexJs: string;
  busytexWasm: string;
  pipelineJs: string;
  biberLoaderJs: string;
  coreLoader: string;
  coreData: string;
  biberJs: string;
  biberWasm: string;
  biberData: string;
  indexUrl: string;
  texmfBase: string;
  defaultPrefetch: Partial<Record<'pdflatex' | 'xelatex' | 'lualatex', readonly string[]>>;
  packagePrefetch: boolean;
  progressTotals: Record<string, number> | null;
}

export interface RunRequest {
  tool: Tool;
  mainFile: string;
  files: [string, Uint8Array][];
  prefetch: string[];
  options: { haltOnError: boolean; draft: boolean };
}

export interface RunReply {
  exitCode: number;
  log: string;
  outputs: [string, Uint8Array][];
  fetchedTexFiles: string[];
  treeFetches: number;
}

export type ToWorker =
  | { type: 'init'; config: WorkerConfig }
  | { type: 'run'; id: number; req: RunRequest };

export type FailureKind = 'network' | 'internal';

export type FromWorker =
  | { type: 'progress'; loadedBytes: number; totalBytes: number | null }
  | { type: 'bytes' }
  | { type: 'downloads'; open: number }
  | { type: 'ready' }
  | { type: 'init-failed'; kind: FailureKind; message: string }
  | { type: 'result'; id: number; reply: RunReply }
  | { type: 'run-failed'; id: number; kind: FailureKind; message: string; broken: boolean };
