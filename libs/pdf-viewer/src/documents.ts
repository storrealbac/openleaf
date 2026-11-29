import { getDocument, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';

// One PDF.js worker for the whole page, shared by every document. The viewer
// replaces its document after every compile (often once a second); starting a
// worker per document would cost a thread start and a script parse each time.
// Vite bundles `pdf.worker.ts` (which imports PDF.js's worker build) as a module worker.
let sharedWorker: PDFWorker | null = null;
function worker(): PDFWorker {
  if (!sharedWorker || sharedWorker.destroyed) {
    const port = new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module', name: 'pdfjs' });
    // The constructor's declared type for `port` is `null` (inferred from its JSDoc default); it accepts a Worker.
    sharedWorker = new PDFWorker({ port: port as never });
  }
  return sharedWorker;
}

let live = 0;
let loads = 0;

/** Counters for tests: documents currently open, and documents ever loaded. */
export function documentStats(): { live: number; loads: number } {
  return { live, loads };
}

export interface LoadedDocument {
  /** Resolves with the document, or rejects if the bytes are not a PDF or `destroy` was called. */
  readonly promise: Promise<PDFDocumentProxy>;
  /** Cancels loading or closes the document. Safe to call more than once. */
  destroy(): void;
}

/**
 * Opens a PDF from bytes. PDF.js takes ownership of the buffer it is given
 * (it may transfer it to the worker), so it gets a copy and the caller's array
 * stays intact.
 */
export function loadDocument(bytes: Uint8Array): LoadedDocument {
  loads += 1;
  live += 1;
  let destroyed = false;
  const task = getDocument({
    data: bytes.slice(),
    worker: worker(),
    // Pages render on the main thread into canvases the viewer owns; this keeps
    // swaps synchronous and pixels readable.
    disableWorkerRendering: true,
  });
  return {
    promise: task.promise,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      live -= 1;
      void task.destroy().catch(() => undefined);
    },
  };
}
