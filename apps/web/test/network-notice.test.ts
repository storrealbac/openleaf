// What the PDF pane and the compile status say after a compile whose download failed. A part of the app itself (the
// engine's worker) that a deploy removed never comes by trying again, only by reloading the page.
import type { CompileState } from '@core/application';
import type { Language } from '@lib/i18n';
import { initI18n } from '@lib/i18n/bundled';
import { TooltipProvider } from '@lib/ui';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it } from 'vitest';
import { CompileStatus } from '../app/features/workspace/CompileStatus';
import { PdfPane } from '../app/features/workspace/PdfPane';

const FAILED = {
  status: 'done', outcome: 'network-error', pdf: null, pdfFresh: false, synctex: null, diagnostics: [], log: 'could not download', passes: 0, ms: 0,
} satisfies CompileState;

function draw(language: Language, part: ReactNode): string {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: initI18n(language, { document: null }) }, createElement(TooltipProvider, null, part)));
}
const pane = (language: Language, state: CompileState) => draw(language, createElement(PdfPane, { state, pdf: null, onRetry() {}, onShowLog() {} }));
const status = (language: Language, state: CompileState) => draw(language, createElement(CompileStatus, { state, stats: null, onClick() {} }));

const LANGUAGES: [Language, string, string][] = [
  ['en', 'A part of the app could not be downloaded.', 'reload the page'],
  ['es', 'No se pudo descargar una parte de la aplicación.', 'recarga la página'],
  ['de', 'Ein Teil der App konnte nicht heruntergeladen werden.', 'laden Sie die Seite neu'],
  ['fr', 'Une partie de l’application n’a pas pu être téléchargée.', 'rechargez la page'],
];

describe('the notice of a failed download', () => {
  it.each(LANGUAGES)('in %s, a missing part of the app: what is missing, and to reload the page', (language, missing, reload) => {
    const state: CompileState = { ...FAILED, appPartMissing: true };
    for (const drawn of [pane(language, state), status(language, state)]) {
      expect(drawn).toContain(missing);
      expect(drawn).toContain(reload);
    }
  });

  it.each(LANGUAGES)('in %s, a TeX file: as before, with no word of reloading', (language, missing, reload) => {
    for (const drawn of [pane(language, FAILED), status(language, FAILED)]) {
      expect(drawn).toContain('TeX');
      expect(drawn).not.toContain(missing);
      expect(drawn).not.toContain(reload);
    }
  });
});
