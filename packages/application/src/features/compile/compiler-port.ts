import type { Tool } from '@core/domain';
export interface ToolRun {
  tool: Tool;
  mainFile: string;
  files: ReadonlyMap<string, Uint8Array>;
  prefetch?: readonly string[];
  options?: { haltOnError?: boolean; draft?: boolean };
}
export interface ToolResult {
  exitCode: number;
  log: string;
  outputs: ReadonlyMap<string, Uint8Array>;
  fetchedTexFiles: readonly string[];
  treeFetches: number;
  ms: number;
}
export class CompilerNetworkError extends Error {
  constructor(message?: string, readonly appPartMissing = false) {
    super(message);
  }
}
export interface CompilerPort {
  warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void>;
  run(req: ToolRun, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
  dispose(): void;
}
