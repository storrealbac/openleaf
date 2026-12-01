// What the engine's files are read through while it loads: the readers the engine has (a script's text, the WebAssembly
// compiler, a byte reader, gunzip) get the body unchanged, and the end is told once, however it comes.
import { describe, expect, it } from 'vitest';
import { watchBody } from '../src/watch-body';

const chunk = (...bytes: number[]) => Uint8Array.from(bytes);

/** A body of these chunks that then ends, or fails. */
function body(chunks: readonly Uint8Array<ArrayBuffer>[], failure?: Error): ReadableStream<Uint8Array<ArrayBuffer>> {
  let next = 0;
  return new ReadableStream({
    pull(controller) {
      const c = chunks[next++];
      if (c) controller.enqueue(c);
      else if (failure) controller.error(failure);
      else controller.close();
    },
  });
}

function watched(source: ReadableStream<Uint8Array<ArrayBuffer>>) {
  const told: unknown[] = [];
  return { told, stream: watchBody(source, (n) => told.push(n), (error?: unknown) => told.push(error ?? 'end')) };
}

describe('watchBody', () => {
  it('gives every byte on, and tells the end after the last one', async () => {
    const w = watched(body([chunk(104, 101), chunk(108, 108, 111)]));
    expect(await new Response(w.stream).text()).toBe('hello');
    expect(w.told).toEqual([2, 3, 'end']);
  });

  it('tells the end of an empty body', async () => {
    const w = watched(body([]));
    expect(await new Response(w.stream).text()).toBe('');
    expect(w.told).toEqual(['end']);
  });

  it('feeds the WebAssembly compiler', async () => {
    const w = watched(body([chunk(0x00, 0x61, 0x73, 0x6d), chunk(0x01, 0x00, 0x00, 0x00)]));
    const response = new Response(w.stream, { headers: { 'content-type': 'application/wasm' } });
    expect(await WebAssembly.compileStreaming(response)).toBeInstanceOf(WebAssembly.Module);
    expect(w.told).toEqual([4, 4, 'end']);
  });

  it('feeds gunzip', async () => {
    const zipped = new Uint8Array(await new Response(new Blob(['index']).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    const w = watched(body([zipped]));
    expect(await new Response(w.stream.pipeThrough(new DecompressionStream('gzip'))).text()).toBe('index');
    expect(w.told).toEqual([zipped.byteLength, 'end']);
  });

  it('a download that breaks off is over with its error, told before its reader fails with the same one', async () => {
    const failure = new Error('connection reset');
    const w = watched(body([chunk(1)], failure));
    const reader = w.stream.getReader();
    expect((await reader.read()).value).toEqual(chunk(1));
    await reader.read().catch((error: unknown) => w.told.push(['its reader', error]));
    expect(w.told).toEqual([1, failure, ['its reader', failure]]);
  });

  it('a reader that gives up cancels the download, which is then over', async () => {
    let cancelled: unknown = null;
    const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: (controller) => controller.enqueue(chunk(1)),
      cancel: (reason) => {
        cancelled = reason;
      },
    });
    const w = watched(source);
    const reader = w.stream.getReader();
    await reader.read();
    await reader.cancel('enough');
    expect(cancelled).toBe('enough');
    // Over, and not failed: the reader wanted no more of it.
    expect(w.told.filter((t) => typeof t !== 'number')).toEqual(['end']);
  });
});
