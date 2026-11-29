import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The text the PDF viewer shows. Same shape as `PdfViewerLabels` in
 * @lib/pdf-viewer (libraries may not import each other, so it is restated
 * here; TypeScript matches the two structurally).
 */
export interface PdfLabels {
  toolbar: string;
  zoomIn: string;
  zoomOut: string;
  fitWidth: string;
  empty: string;
  pageStatus(page: number, total: number): string;
}

/** The PDF viewer's `labels`, in the language of `t` (from `useTranslation('pdf')` or `i18n.getFixedT(null, 'pdf')`). */
export function pdfViewerLabels(t: TFunction<'pdf'>): PdfLabels {
  return {
    toolbar: t('toolbar'),
    zoomIn: t('zoomIn'),
    zoomOut: t('zoomOut'),
    fitWidth: t('fitWidth'),
    empty: t('empty'),
    pageStatus: (page, total) => t('pageStatus', { page, total }),
  };
}

/** `pdfViewerLabels` in the current UI language; a new object only when the language changes. */
export function usePdfViewerLabels(): PdfLabels {
  const { t } = useTranslation('pdf');
  return useMemo(() => pdfViewerLabels(t), [t]);
}
