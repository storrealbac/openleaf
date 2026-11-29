import type { Tool } from '@core/domain';
export interface ToolRun {
  tool: Tool;
  mainFile: string;
  /** Sources plus aux files carried over from earlier runs, keyed by project-relative path. */
  files: ReadonlyMap<string, Uint8Array>;
  /** TeX Live files this project fetched before; the adapter fetches them in parallel first. */
  prefetch?: readonly string[];
}
export interface ToolResult {
  exitCode: number;
  log: string;
  /** Files the tool wrote or changed (.aux, .toc, .bbl, .bcf, .pdf, .synctex.gz ...). */
  outputs: ReadonlyMap<string, Uint8Array>;
  /** Every TeX Live tree file the run read, wherever it came from (fetched now, prefetched, or already cached). */
  fetchedTexFiles: readonly string[];
  /** Files fetched one at a time during the run itself, after the prefetch. */
  treeFetches: number;
  ms: number;
}
export class CompilerNetworkError extends Error {}
export interface CompilerPort {
  warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void>;
  run(req: ToolRun): Promise<ToolResult>;   // rejects with CompilerNetworkError when a needed download fails
  dispose(): void;
}
