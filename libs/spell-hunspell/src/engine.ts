// Hunspell's C API on the Emscripten module of `hunspell-wasm` (wasm/hunspell.js and .wasm), called
// directly rather than through the package's own wrapper (dist/Hunspell.js): that wrapper imports
// `fs/promises` for its file helpers, keeps a JavaScript object per allocation, and loads the
// `.wasm` itself; this file allocates and frees every string itself and never fetches anything.
//
// Memory: each call mallocs the word (UTF-8, NUL-terminated) and frees it before returning; a
// suggestion list is freed with Hunspell_free_list, and the pointer cell for it with free. Nothing
// is kept between calls, so a long session does not grow the heap. The whole module (its linear
// memory, Hunspell's tables) goes away when the worker that holds it is terminated.

/** The exports of the Emscripten module that this file uses. */
export interface HunspellModule {
  readonly HEAPU8: Uint8Array;
  readonly HEAPU32: Uint32Array;
  readonly FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void };
  _malloc(size: number): number;
  _free(ptr: number): void;
  _Hunspell_create(affPath: number, dicPath: number): number;
  _Hunspell_destroy(handle: number): void;
  _Hunspell_spell(handle: number, word: number): number;
  _Hunspell_suggest(handle: number, list: number, word: number): number;
  _Hunspell_free_list(handle: number, list: number, count: number): void;
}

/** Longer words are answered without the engine: no word of these languages is this long, and Hunspell refuses them anyway. */
export const MAX_WORD_LENGTH = 100;
/** The contract's limit on suggestions. */
export const MAX_SUGGESTIONS = 8;

// A word with white space, a control or format character, or half a surrogate pair is no word of a
// dictionary: answered false (and no suggestions) without reaching the engine, so nothing in it
// (a NUL that would end the C string early, a direction mark) can change what the engine sees.
const UNFIT = /[\s\p{Cc}\p{Cf}\p{Cs}]/u;

/** Whether a word is given to the engine at all. */
export const fitForEngine = (word: string): boolean => word.length > 0 && word.length <= MAX_WORD_LENGTH && !UNFIT.test(word);

/** U+2019 (right single quotation mark) and U+02BC (modifier letter apostrophe) made a plain apostrophe. */
export const plainApostrophes = (s: string): string => s.replace(/[\u2019\u02bc]/g, "'");

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export class HunspellEngine {
  private handle: number;

  /** Loads one dictionary. The `.aff` and `.dic` are UTF-8 (`SET UTF-8`), written to MEMFS only while Hunspell reads them. */
  constructor(private readonly m: HunspellModule, aff: Uint8Array, dic: Uint8Array) {
    const affPath = '/dictionary.aff';
    const dicPath = '/dictionary.dic';
    m.FS.writeFile(affPath, aff);
    m.FS.writeFile(dicPath, dic);
    const a = this.cString(affPath);
    const d = this.cString(dicPath);
    try {
      this.handle = m._Hunspell_create(a, d);
    } finally {
      m._free(a);
      m._free(d);
      m.FS.unlink(affPath);
      m.FS.unlink(dicPath);
    }
    if (this.handle === 0) throw new Error('Hunspell could not load the dictionary');
  }

  check(word: string): boolean {
    if (!fitForEngine(word) || this.handle === 0) return false;
    const w = this.cString(word);
    try {
      return this.m._Hunspell_spell(this.handle, w) !== 0;
    } finally {
      this.m._free(w);
    }
  }

  suggest(word: string): string[] {
    if (!fitForEngine(word) || this.handle === 0) return [];
    const m = this.m;
    const w = this.cString(word);
    const cell = m._malloc(4);
    try {
      m.HEAPU32[cell >>> 2] = 0;
      const count = m._Hunspell_suggest(this.handle, cell, w);
      const list = m.HEAPU32[cell >>> 2] ?? 0;
      if (count <= 0 || list === 0) return [];
      const out: string[] = [];
      for (let k = 0; k < count; k++) {
        // The French .aff turns ' into ’ in what it suggests (OCONV); the caller writes LaTeX source
        // with a plain apostrophe, so ’ and ʼ come back as '. A duplicate this makes is dropped.
        const s = plainApostrophes(this.readCString(m.HEAPU32[(list >>> 2) + k] ?? 0));
        if (s !== '' && !out.includes(s)) out.push(s);
      }
      m._Hunspell_free_list(this.handle, cell, count);
      return out.slice(0, MAX_SUGGESTIONS);
    } finally {
      m._free(cell);
      m._free(w);
    }
  }

  destroy(): void {
    if (this.handle === 0) return;
    this.m._Hunspell_destroy(this.handle);
    this.handle = 0;
  }

  /** Bytes of the module's linear memory (what the engine holds, dictionary tables included). */
  memoryBytes(): number {
    return this.m.HEAPU8.byteLength;
  }

  /** Mallocs `s` as UTF-8 with a NUL; the caller frees it. A lone surrogate becomes U+FFFD (TextEncoder's rule). */
  private cString(s: string): number {
    const room = s.length * 3 + 1; // UTF-8 takes at most 3 bytes per UTF-16 unit
    const ptr = this.m._malloc(room);
    if (ptr === 0) throw new Error('the spell check engine is out of memory');
    // HEAPU8 is read after malloc: a malloc that grows the memory replaces the view.
    const heap = this.m.HEAPU8;
    const { written } = encoder.encodeInto(s, heap.subarray(ptr, ptr + room - 1));
    heap[ptr + written] = 0;
    return ptr;
  }

  private readCString(ptr: number): string {
    if (ptr === 0) return '';
    const heap = this.m.HEAPU8;
    let end = ptr;
    while (end < heap.length && heap[end] !== 0) end++;
    return decoder.decode(heap.subarray(ptr, end));
  }
}
