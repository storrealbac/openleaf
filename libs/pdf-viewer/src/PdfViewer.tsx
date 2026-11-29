import type { JSX } from 'react';

export interface PdfViewerProps {
  pdf: Uint8Array | null;
  theme: 'light' | 'dark';
  onPointClick?(p: { page: number; x: number; y: number }): void;   // PDF points, origin bottom-left
}

/** Scaffold placeholder. Task 6 implements it on PDF.js. */
export function PdfViewer(props: PdfViewerProps): JSX.Element {
  return <div data-slot="pdf-viewer" data-theme={props.theme} data-empty={props.pdf === null} className="h-full w-full" />;
}
