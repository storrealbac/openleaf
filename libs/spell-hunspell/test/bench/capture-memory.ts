// Captures the WebAssembly memory of whatever module the worker instantiates next, so both
// candidates are measured the same way (the size of their linear memory after loading).
let captured: WebAssembly.Memory | null = null;

function remember(exports: WebAssembly.Exports): void {
  for (const value of Object.values(exports)) if (value instanceof WebAssembly.Memory) captured = value;
}

export function captureWasmMemory(): () => number | null {
  const instantiate = WebAssembly.instantiate.bind(WebAssembly);
  const patched = async (...args: Parameters<typeof WebAssembly.instantiate>): Promise<unknown> => {
    const result: unknown = await (instantiate as (...a: unknown[]) => Promise<unknown>)(...args);
    if (result instanceof WebAssembly.Instance) remember(result.exports);
    else if (typeof result === 'object' && result !== null && 'instance' in result) remember((result as WebAssembly.WebAssemblyInstantiatedSource).instance.exports);
    return result;
  };
  (WebAssembly as { instantiate: unknown }).instantiate = patched;
  const streaming = WebAssembly.instantiateStreaming?.bind(WebAssembly);
  if (streaming) {
    (WebAssembly as { instantiateStreaming: unknown }).instantiateStreaming = async (...args: Parameters<typeof WebAssembly.instantiateStreaming>) => {
      const result = await streaming(...args);
      remember(result.instance.exports);
      return result;
    };
  }
  // A module that imports its memory (hunspell-asm's glue makes it with `new WebAssembly.Memory`).
  const Memory = WebAssembly.Memory;
  (WebAssembly as { Memory: unknown }).Memory = function (descriptor: WebAssembly.MemoryDescriptor) {
    const made = new Memory(descriptor);
    captured = made;
    return made;
  } as unknown as typeof WebAssembly.Memory;
  (WebAssembly.Memory as unknown as { prototype: unknown }).prototype = Memory.prototype;
  return () => captured?.buffer.byteLength ?? null;
}

export function jsHeap(): number | null {
  const memory = (performance as { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? memory.usedJSHeapSize : null;
}
