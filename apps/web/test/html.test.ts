// The <html> element the root writes: the language of the page shown, and the direction that language is read in.
import type { Language } from '@lib/i18n';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoutesStub } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { Layout } from '../app/root';
import { useLanguageStore } from '../app/state/language';

/** The app's language. Drawn without a browser, a store shows its first state. */
function appLanguage(language: Language): void {
  Object.assign(useLanguageStore.getInitialState(), { language });
}

afterEach(() => {
  appLanguage('en');
});

function html(path: string): string {
  const Page = createRoutesStub([{ path: '*', Component: () => createElement(Layout, null, 'the page') }]);
  const markup = renderToStaticMarkup(createElement(Page, { initialEntries: [path] }));
  return markup.slice(0, markup.indexOf('>') + 1);
}

describe('<html>', () => {
  it.each(['en', 'es', 'de', 'fr'] as const)('an app page in %s has its language and is read from left to right', (language) => {
    appLanguage(language);
    for (const path of ['/projects', '/p/1', '/selftest']) expect(html(path), path).toBe(`<html lang="${language}" dir="ltr">`);
  });

  it.each([
    ['/', 'en'],
    ['/es', 'es'],
    ['/de/privacy', 'de'],
  ])('the public page %s has the language of its address, and the same direction, so that the app’s can be hydrated from it', (path, language) => {
    expect(html(path)).toBe(`<html lang="${language}" dir="ltr">`);
  });
});
