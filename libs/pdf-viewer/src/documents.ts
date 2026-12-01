import { getDocument, PDFWorker, type PDFDocumentProxy } from 'pdfjs-dist';

let sharedWorker: PDFWorker | null = null;
function worker(): PDFWorker {
  if (!sharedWorker || sharedWorker.destroyed) {
    const port = new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module', name: 'pdfjs' });
    sharedWorker = new PDFWorker({ port: port as never });
  }
  return sharedWorker;
}

let live = 0;
let loads = 0;

export function documentStats(): { live: number; loads: number } {
  return { live, loads };
}

export interface LoadedDocument {
  readonly promise: Promise<PDFDocumentProxy>;
  destroy(): void;
}

export function loadDocument(bytes: Uint8Array): LoadedDocument {
  loads += 1;
  live += 1;
  let destroyed = false;
  const task = getDocument({
    data: bytes.slice(),
    worker: worker(),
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
