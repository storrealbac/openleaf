// Messages between createBusytexCompiler (page) and the engine worker.
import type { Tool } from '@core/domain';

/** Absolute asset URLs, resolved from manifest.json by the page. */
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
  /** Tree files fetched, best effort, before each engine's runs (see DEFAULT_PREFETCH). */
  defaultPrefetch: Partial<Record<'pdflatex' | 'xelatex' | 'lualatex', readonly string[]>>;
  /** Raw byte sizes of the downloads warmUp makes, by URL, when the manifest lists them all. */
  progressTotals: Record<string, number> | null;
}

export interface RunRequest {
  tool: Tool;
  mainFile: string;
  files: [string, Uint8Array][];
  prefetch: string[];
  /** Engine runs only; helpers ignore them. */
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
  /** Bytes of a download `progress` does not count (a script) arrived while the engine loads. */
  | { type: 'bytes' }
  /** How many of the engine's downloads are unfinished now, while it loads: told when one starts or is over. */
  | { type: 'downloads'; open: number }
  | { type: 'ready' }
  | { type: 'init-failed'; kind: FailureKind; message: string }
  | { type: 'result'; id: number; reply: RunReply }
  /** `broken`: the engine may be in a bad state; the page replaces the worker. */
  | { type: 'run-failed'; id: number; kind: FailureKind; message: string; broken: boolean };
