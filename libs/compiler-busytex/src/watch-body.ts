/**
 * A download's body, unchanged, that says when bytes of it pass and, once, when it is over: read to its last byte,
 * failed (then with the error, before whoever reads it gets it), or given up by whoever reads it.
 */
export function watchBody(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  onBytes: (count: number) => void,
  onEnd: (error?: unknown) => void,
): ReadableStream<Uint8Array<ArrayBuffer>> {
  const reader = body.getReader();
  let over = false;
  const end = (error?: unknown): void => {
    if (over) return;
    over = true;
    onEnd(error);
  };
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          end();
          controller.close();
          return;
        }
        onBytes(next.value.byteLength);
        controller.enqueue(next.value);
      } catch (error) {
        end(error);
        controller.error(error);
      }
    },
    async cancel(reason) {
      end();
      await reader.cancel(reason);
    },
  });
}
