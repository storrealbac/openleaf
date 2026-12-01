// What the person sees when a page cannot be shown: an error thrown while it is drawn, or data that did not arrive
// (formal review, shell-bootstrap cx9). React Router draws the root route's own boundary, or its default one.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as root from '../app/root';
import { useLanguageStore } from '../app/state/language';

afterEach(() => {
  useLanguageStore.getState().set('en');
  vi.restoreAllMocks();
});

/** The page at this address, whose data or drawing failed. */
function draw(path: string, error: unknown): string {
  const ErrorBoundary = (root as { ErrorBoundary?: () => React.ReactNode }).ErrorBoundary;
  const router = createMemoryRouter([{ id: 'root', path: '*', Component: () => 'the page', ...(ErrorBoundary ? { ErrorBoundary } : {}) }], {
    initialEntries: [path],
    hydrationData: { errors: { root: error } },
  });
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

const FAILURE = new TypeError('Failed to fetch /_.data');

describe('a page that cannot be shown (shell, cx9)', () => {
  it.each([
    ['/', 'en', 'this page cannot be shown', 'Reload', 'Projects'],
    ['/es/privacy', 'es', 'esta página no se puede mostrar', 'Recargar', 'Proyectos'],
    ['/de', 'de', 'diese Seite kann nicht angezeigt werden', 'Neu laden', 'Projekte'],
    ['/fr', 'fr', 'cette page ne peut pas être affichée', 'Recharger', 'Projets'],
  ])('%s says so in the language of the page (%s), with a way to reload it and one back to the projects', (path, _language, sentence, reload, projects) => {
    const drawn = draw(path, FAILURE);
    expect(drawn).toContain(sentence);
    expect(drawn).toMatch(new RegExp(`<button[^>]*>${reload}</button>`));
    expect(drawn).toMatch(new RegExp(`<a [^>]*href="/projects"[^>]*>${projects}</a>`));
  });

  it('in the app, in the app’s language', () => {
    useLanguageStore.getState().set('de');
    expect(draw('/p/1', FAILURE)).toContain('diese Seite kann nicht angezeigt werden');
  });

  it.each([
    ['an error', FAILURE],
    ['a refused request', { status: 503, statusText: 'Service Unavailable', internal: false, data: 'upstream' }],
    ['a thrown value', 'boom'],
  ])('%s: the person sees no stack and no technical text', (_what, error) => {
    const drawn = draw('/', error);
    expect(drawn).toContain('this page cannot be shown');
    for (const technical of ['Application Error', 'Failed to fetch', 'TypeError', '503', 'Unavailable', 'boom', 'page-failed.test']) expect(drawn).not.toContain(technical);
  });
});
