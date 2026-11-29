import { describe, expect, it } from 'vitest';
import { initI18n } from '../src/bundled';
import { pdfViewerLabels } from '../src/index';

describe('pdfViewerLabels', () => {
  it('fills every label, with page and total in pageStatus', () => {
    const en = pdfViewerLabels(initI18n('en').getFixedT(null, 'pdf'));
    expect(en).toMatchObject({ toolbar: 'PDF toolbar', zoomIn: 'Zoom in', zoomOut: 'Zoom out', fitWidth: 'Fit to width' });
    expect(en.pageStatus(2, 13)).toBe('Page 2 of 13');
    expect(pdfViewerLabels(initI18n('de').getFixedT(null, 'pdf')).pageStatus(2, 13)).toBe('Seite 2 von 13');
  });
});
