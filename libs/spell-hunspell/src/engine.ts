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

export const MAX_WORD_LENGTH = 100;
export const MAX_SUGGESTIONS = 8;

const UNFIT = /[\s\p{Cc}\p{Cf}\p{Cs}]/u;

export const fitForEngine = (word: string): boolean => word.length > 0 && word.length <= MAX_WORD_LENGTH && !UNFIT.test(word);

export const plainApostrophes = (s: string): string => s.replace(/[\u2019\u02bc]/g, "'");

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export class HunspellEngine {
  private handle: number;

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

  memoryBytes(): number {
    return this.m.HEAPU8.byteLength;
  }

  private cString(s: string): number {
    const room = s.length * 3 + 1;
    const ptr = this.m._malloc(room);
    if (ptr === 0) throw new Error('the spell check engine is out of memory');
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
