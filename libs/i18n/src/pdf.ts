import type { TFunction } from 'i18next';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

export interface PdfLabels {
  toolbar: string;
  zoomIn: string;
  zoomOut: string;
  fitWidth: string;
  empty: string;
  pageStatus(page: number, total: number): string;
}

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

export function usePdfViewerLabels(): PdfLabels {
  const { t } = useTranslation('pdf');
  return useMemo(() => pdfViewerLabels(t), [t]);
}
