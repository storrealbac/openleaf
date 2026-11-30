import { describe, expect, it } from 'vitest';
import { ENGINE_MAX_MEMORY, patchBusytexSource, patchWasmMemoryMax, wasmMemoryPatchStream } from '../src/engine-patch';

/** KPSE_REMOTE.pathFor as busytex.js of texlyre-busytex 1.4.1 has it. */
const PATH_FOR = `pathFor:function (name, format) {
              var safe = name.replace(/[^a-zA-Z0-9._-]/g, '_');
              return KPSE_REMOTE.dir + '/' + format + '_' + safe;
          },`;
/** getHeapMax as busytex.js of texlyre-busytex 1.4.1 has it. */
const HEAP_MAX = `
  var getHeapMax = () =>
      // Stay one Wasm page short of 4GB: while e.g. Chrome is able to allocate
      // casing all heap size related code to treat 0 specially.
      603979776;
  var _emscripten_get_heap_max = () => getHeapMax();
`;

describe('patchBusytexSource', () => {
  it('saves fetched files under a folder per format, keeping their own names', () => {
    const made: string[] = [];
    const FS = { mkdir: (d: string) => made.push(d) };
    const build = new Function('FS', `${patchBusytexSource(HEAP_MAX + 'var KPSE_REMOTE = { dir: \'/tmp/texlive_remote\', ' + PATH_FOR)} }; return KPSE_REMOTE;`);
    const remote = build(FS) as { pathFor(name: string, format: number): string };
    expect(remote.pathFor('cmr10', 3)).toBe('/tmp/texlive_remote/3/cmr10');
    expect(remote.pathFor('My Font', 47)).toBe('/tmp/texlive_remote/47/My_Font');
    expect(made).toEqual(['/tmp/texlive_remote/3', '/tmp/texlive_remote/47']);
  });

  it('raises the heap limit the engine grows its memory to', () => {
    const heapMax = new Function(`${patchBusytexSource(`${HEAP_MAX} var KPSE_REMOTE = { ${PATH_FOR} };`)} return _emscripten_get_heap_max();`);
    expect(heapMax()).toBe(ENGINE_MAX_MEMORY);
  });

  it('refuses an engine build without the expected code', () => {
    expect(() => patchBusytexSource('var KPSE_REMOTE = {};' + HEAP_MAX)).toThrow(/not the expected build: its remote file path/);
    expect(() => patchBusytexSource(PATH_FOR + PATH_FOR + HEAP_MAX)).toThrow(/not the expected build/);
    expect(() => patchBusytexSource(PATH_FOR)).toThrow(/not the expected build: its heap limit/);
  });
});

/** A module with one function section and the build's memory: min 1024 pages, max 9216 (576 MiB), exported. */
const MODULE = Uint8Array.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00, // type section: () -> ()
  0x03, 0x02, 0x01, 0x00, // function section: one function of type 0
  0x05, 0x06, 0x01, 0x01, 0x80, 0x08, 0x80, 0x48, // memory: flags 1, min 1024, max 9216
  0x07, 0x0a, 0x01, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, // export "memory"
  0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b, // code: empty body
]);

/** The memory limits of a module, read the same way the engine's loader would see them. */
function limits(bytes: Uint8Array): { min: number; max: number } {
  const at = bytes.indexOf(0x05, 8);
  const read = (i: number): [number, number] => {
    let v = 0;
    let s = 0;
    for (;;) {
      const b = bytes[i++] ?? 0;
      v += (b & 0x7f) * 2 ** s;
      s += 7;
      if (!(b & 0x80)) return [v, i];
    }
  };
  const [, afterSize] = read(at + 1);
  const [, afterCount] = read(afterSize);
  const [min, afterMin] = read(afterCount + 1);
  const [max] = read(afterMin);
  return { min, max };
}

describe('patchWasmMemoryMax', () => {
  it('raises only the maximum, and the module still compiles', () => {
    const patched = patchWasmMemoryMax(MODULE);
    expect(patched).not.toBeNull();
    expect(limits(patched!)).toEqual({ min: 1024, max: ENGINE_MAX_MEMORY / 65536 });
    expect(WebAssembly.validate(patched!)).toBe(true);
    expect(WebAssembly.Module.exports(new WebAssembly.Module(patched!))).toEqual([{ name: 'memory', kind: 'memory' }]);
  });

  it('asks for more bytes while the memory section is incomplete', () => {
    for (const n of [0, 7, 12, 19, 25]) expect(patchWasmMemoryMax(MODULE.subarray(0, n))).toBeNull();
    expect(patchWasmMemoryMax(MODULE.subarray(0, 26))).not.toBeNull();
  });

  it('refuses a module that is not the expected build', () => {
    const other = MODULE.slice();
    other[25] = 0x40; // max 8192 pages
    expect(() => patchWasmMemoryMax(other)).toThrow(/not the expected build: maximum/);
    expect(() => patchWasmMemoryMax(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/no wasm header/);
  });

  it('patches the same way when the bytes arrive in small chunks', async () => {
    const chunks = [3, 9, 1, 8, 2, 100].reduce<Uint8Array[]>((out, n) => {
      const used = out.reduce((s, c) => s + c.length, 0);
      if (used < MODULE.length) out.push(MODULE.subarray(used, used + n));
      return out;
    }, []);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) c.enqueue(chunk);
        c.close();
      },
    }).pipeThrough(wasmMemoryPatchStream());
    const out = new Uint8Array(await new Response(stream).arrayBuffer());
    expect([...out]).toEqual([...patchWasmMemoryMax(MODULE)!]);
  });
});
