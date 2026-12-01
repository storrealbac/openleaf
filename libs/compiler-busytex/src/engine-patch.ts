export const ENGINE_MAX_MEMORY = 2 ** 31 - 65536;
const BUILD_MAX_MEMORY = 603979776;
const PAGE = 65536;

interface SourcePatch {
  what: string;
  original: string;
  patched: string;
}

const SOURCE_PATCHES: SourcePatch[] = [
  {
    what: 'its remote file path (KPSE_REMOTE.pathFor)',
    original: "return KPSE_REMOTE.dir + '/' + format + '_' + safe;",
    patched:
      "var formatDir = KPSE_REMOTE.dir + '/' + format; try { FS.mkdir(formatDir); } catch (e) { } return formatDir + '/' + safe;",
  },
  {
    what: 'its heap limit (getHeapMax)',
    original: `      ${BUILD_MAX_MEMORY};\n  var _emscripten_get_heap_max = () => getHeapMax();`,
    patched: `      ${ENGINE_MAX_MEMORY};\n  var _emscripten_get_heap_max = () => getHeapMax();`,
  },
];

export function patchBusytexSource(code: string): string {
  let out = code;
  for (const p of SOURCE_PATCHES) {
    const at = out.indexOf(p.original);
    if (at < 0 || out.indexOf(p.original, at + 1) >= 0) {
      throw new Error(`busytex.js is not the expected build: ${p.what} was not found once`);
    }
    out = out.slice(0, at) + p.patched + out.slice(at + p.original.length);
  }
  return out;
}

function readLeb(bytes: Uint8Array, at: number): { value: number; next: number } | null {
  let value = 0;
  let shift = 0;
  for (let i = at; i < bytes.length && shift < 35; i++) {
    const b = bytes[i] ?? 0;
    value += (b & 0x7f) * 2 ** shift;
    shift += 7;
    if ((b & 0x80) === 0) return { value, next: i + 1 };
  }
  return null;
}

function leb(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v > 0) b |= 0x80;
    out.push(b);
  } while (v > 0);
  return out;
}

export function patchWasmMemoryMax(head: Uint8Array, maxBytes = ENGINE_MAX_MEMORY): Uint8Array<ArrayBuffer> | null {
  const fail = (why: string): never => {
    throw new Error(`busytex.wasm is not the expected build: ${why}`);
  };
  if (head.length < 8) return null;
  if (head[0] !== 0 || head[1] !== 0x61 || head[2] !== 0x73 || head[3] !== 0x6d) fail('no wasm header');
  let at = 8;
  for (;;) {
    if (at >= head.length) return null;
    const id = head[at] ?? 0;
    const size = readLeb(head, at + 1);
    if (!size) return null;
    if (id === 5) {
      const end = size.next + size.value;
      if (end > head.length) return null;
      const count = readLeb(head, size.next);
      if (!count || count.value !== 1) fail('not one memory');
      const flags = head[count!.next];
      if (flags !== 1) fail(`memory flags ${flags}, expected 1 (a maximum, not shared, 32-bit)`);
      const min = readLeb(head, count!.next + 1);
      const max = min && readLeb(head, min.next);
      if (!min || !max || max.next !== end) fail('unreadable memory limits');
      if (max!.value * PAGE !== BUILD_MAX_MEMORY) fail(`maximum ${max!.value * PAGE} bytes, expected ${BUILD_MAX_MEMORY}`);
      const body = [1, 1, ...leb(min!.value), ...leb(Math.floor(maxBytes / PAGE))];
      const section = Uint8Array.from([5, ...leb(body.length), ...body]);
      const out = new Uint8Array(head.length - (end - at) + section.length);
      out.set(head.subarray(0, at), 0);
      out.set(section, at);
      out.set(head.subarray(end), at + section.length);
      return out;
    }
    if (id > 5 && id !== 0) fail('no memory section before the global section (the memory is imported?)');
    at = size.next + size.value;
  }
}

export function wasmMemoryPatchStream(maxBytes = ENGINE_MAX_MEMORY): TransformStream<Uint8Array, Uint8Array> {
  let head: Uint8Array | null = new Uint8Array(0);
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (!head) {
        controller.enqueue(chunk);
        return;
      }
      const joined = new Uint8Array(head.length + chunk.length);
      joined.set(head, 0);
      joined.set(chunk, head.length);
      const patched = patchWasmMemoryMax(joined, maxBytes);
      if (patched) {
        head = null;
        controller.enqueue(patched);
      } else head = joined;
    },
    flush() {
      if (head) throw new Error('busytex.wasm is not the expected build: it ended before its memory section');
    },
  });
}
