import type { Tool } from '@core/domain';
export interface ToolRun {
  tool: Tool;
  mainFile: string;
  /** Sources plus aux files carried over from earlier runs, keyed by project-relative path. */
  files: ReadonlyMap<string, Uint8Array>;
  /** TeX Live files this project fetched before; the adapter fetches them in parallel first. */
  prefetch?: readonly string[];
  /**
   * Engine runs only (the compile loop sends none to bibtex, biber or makeindex).
   * haltOnError, default false: stop at the first error instead of going on and writing the PDF it can.
   * draft, default false: images are not read, their boxes stay.
   */
  options?: { haltOnError?: boolean; draft?: boolean };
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
export class CompilerNetworkError extends Error {
  /**
   * `appPartMissing`: what did not arrive is a part of the app itself, not of TeX. Trying again helps after a moment
   * offline; after a deploy removed it, only reloading the page does.
   */
  constructor(message?: string, readonly appPartMissing = false) {
    super(message);
  }
}
export interface CompilerPort {
  warmUp(onProgress?: (p: { loadedBytes: number; totalBytes: number | null }) => void): Promise<void>;
  /**
   * Rejects with CompilerNetworkError when a needed download fails.
   *
   * Aborting `signal` ends the run, whether it waits for its turn or is on the engine, and rejects with the signal's
   * reason (by default an AbortError): the only end of a TeX run that loops. The runs asked for after it go on, and
   * the next run or warmUp has a working engine, a fresh one when the abort had to end the old one.
   */
  run(req: ToolRun, opts?: { signal?: AbortSignal }): Promise<ToolResult>;
  dispose(): void;
}
