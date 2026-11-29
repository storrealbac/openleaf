// Entry point of the PDF.js worker. Importing PDF.js's worker build inside a
// worker makes it listen on `self` (see WorkerMessageHandler in pdfjs-dist).
// documents.ts starts it with `new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module' })`,
// the form Vite bundles in both dev and build.
import 'pdfjs-dist/build/pdf.worker.min.mjs';
