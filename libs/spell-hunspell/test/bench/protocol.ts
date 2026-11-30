// What the engine measurements send to a candidate's worker and get back (Task 2, Step 1).
export interface BenchRequest {
  wasm: ArrayBuffer;
  aff: ArrayBuffer;
  dic: ArrayBuffer;
  /** Checked once each, timed together. */
  words: string[];
  /** Checked one by one, answers returned (Review Focus 1 and the non-ASCII words). */
  probe: string[];
  /** Suggested for, timed one by one. */
  misspelled: string[];
}

export interface BenchResult {
  /** From the start of instantiating the module to a loaded dictionary, files already in memory. */
  readyMs: number;
  /** Bytes of the WebAssembly memory after loading, read from the instance's exported Memory. */
  wasmMemoryBytes: number | null;
  /** performance.memory.usedJSHeapSize in the worker after loading (Chromium only), or null. */
  jsHeapBytes: number | null;
  checkMs: number;
  checked: number;
  probe: boolean[];
  suggestMs: number[];
  suggestions: string[][];
  error?: string;
}
