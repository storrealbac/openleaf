export interface BenchRequest {
  wasm: ArrayBuffer;
  aff: ArrayBuffer;
  dic: ArrayBuffer;
  words: string[];
  probe: string[];
  misspelled: string[];
}

export interface BenchResult {
  readyMs: number;
  wasmMemoryBytes: number | null;
  jsHeapBytes: number | null;
  checkMs: number;
  checked: number;
  probe: boolean[];
  suggestMs: number[];
  suggestions: string[][];
  error?: string;
}
