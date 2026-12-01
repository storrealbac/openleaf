// The editor's layout (app/routes/app-layout.tsx): its translations load before it draws anything, and the language they
// are in (formal review, shell-bootstrap). The screens themselves are tested end to end.
import type * as I18nModule from '@lib/i18n';
import { chooseLanguage, createI18n, rememberLanguage, useT, type LanguageStorage } from '@lib/i18n';
import type { i18n as I18n } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Layout from '../app/routes/app-layout';

/** The real package, the same one for every fresh page, with what the layout calls of it watched. */
const { loadI18n, switchTo, productionServices, kept } = vi.hoisted(() => ({
  loadI18n: vi.fn<typeof I18nModule.loadI18n>(),
  switchTo: vi.fn<typeof I18nModule.chooseLanguage>(),
  productionServices: vi.fn((_language: string) => ({})),
  kept: { real: undefined as typeof I18nModule | undefined },
}));
async function keep(original: () => Promise<typeof I18nModule>): Promise<typeof I18nModule> {
  kept.real ??= await original();
  return kept.real;
}
vi.mock('@lib/i18n', async (original) => {
  const real = await keep(() => original<typeof I18nModule>());
  return { ...real, loadI18n, chooseLanguage: switchTo };
});
vi.mock('../app/composition/production', () => ({ productionServices }));

const real = await keep(() => vi.importActual<typeof I18nModule>('@lib/i18n'));

/** This browser's localStorage, holding only the chosen language. */
const stored: LanguageStorage & { value: string | null } = {
  value: null,
  getItem() {
    return this.value;
  },
  setItem(_key: string, value: string) {
    this.value = value;
  },
};

/** The page, as freshly loaded. */
async function page(): Promise<typeof Layout> {
  vi.resetModules();
  return await import('../app/routes/app-layout');
}

/** A screen of the app: its title, in the app's language. */
function Screen() {
  return createElement('h1', null, useT('projects')('title'));
}

/** What the person sees now. */
function draw(layout: typeof Layout): string {
  const router = createMemoryRouter([{ id: 'layout', Component: layout.default, loader: layout.clientLoader, children: [{ index: true, Component: Screen }] }], {
    hydrationData: { loaderData: { layout: null } },
  });
  return renderToStaticMarkup(createElement(RouterProvider, { router }));
}

/** The translations the layout got, in the order it asked for them. */
let instances: I18n[] = [];

beforeEach(() => {
  instances = [];
  stored.value = null;
  vi.stubGlobal('localStorage', stored);
  vi.stubGlobal('navigator', { languages: ['en-GB'], language: 'en-GB' });
  productionServices.mockClear();
  switchTo.mockReset();
  switchTo.mockImplementation(real.chooseLanguage);
  loadI18n.mockReset();
  loadI18n.mockImplementation(async (options) => {
    const i18n = await real.loadI18n(options);
    instances.push(i18n);
    return i18n;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const offline = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'));

describe('translations that do not arrive (shell, cx1 and cx2)', () => {
  it.each([
    ['en', 'Try again'],
    ['es', 'Reintentar'],
    ['de', 'Erneut versuchen'],
    ['fr', 'Réessayer'],
  ])('the page says so in the person’s language (%s) with a way to try again, and the next try draws the app', async (language, retry) => {
    stored.value = language;
    const layout = await page();
    loadI18n.mockImplementationOnce(offline);
    await layout.clientLoader().catch(() => {});
    const failed = draw(layout);
    expect(failed).toContain(retry);
    expect(failed).not.toContain('<h1>title</h1>');

    await layout.clientLoader();
    expect(loadI18n).toHaveBeenCalledTimes(2);
    const drawn = draw(layout);
    expect(drawn).toContain(`<h1>${instances[0]?.t('projects:title')}</h1>`);
    expect(drawn).not.toContain(retry);
  });

  it('loads them once while they are fine', async () => {
    const layout = await page();
    await Promise.all([layout.clientLoader(), layout.clientLoader()]);
    await layout.clientLoader();
    expect(loadI18n).toHaveBeenCalledTimes(1);
    expect(draw(layout)).toContain('<h1>Projects</h1>');
  });
});

describe('the app’s language (shell, cx4 to cx6)', () => {
  /** Another language picked on a public page: it has an instance of its own, which only remembers, and the switcher has a component's i18n. */
  function pickOnAPublicPage(language: 'es' | 'de'): void {
    function Switcher() {
      rememberLanguage(useTranslation('common').i18n, language);
      return null;
    }
    renderToStaticMarkup(createElement(I18nextProvider, { i18n: createI18n('en', { en: { common: {} } }, { storage: stored, document: null }) }, createElement(Switcher)));
  }

  it('a language picked on a public page is the app’s when the person comes back to it', async () => {
    const layout = await page();
    await layout.clientLoader();
    expect(draw(layout)).toContain('<h1>Projects</h1>');
    pickOnAPublicPage('es');
    await layout.clientLoader();
    expect(draw(layout)).toContain('<h1>Proyectos</h1>');
    const { useLanguageStore } = await import('../app/state/language');
    expect(useLanguageStore.getState().language).toBe('es'); // what the root puts on <html lang>
    expect(loadI18n).toHaveBeenCalledTimes(1);
  });

  it('one that cannot be loaded leaves the app in its language, and the next visit tries again', async () => {
    const layout = await page();
    await layout.clientLoader();
    pickOnAPublicPage('es');
    switchTo.mockImplementationOnce(offline);
    await layout.clientLoader();
    expect(draw(layout)).toContain('<h1>Projects</h1>');
    await layout.clientLoader();
    expect(draw(layout)).toContain('<h1>Proyectos</h1>');
  });

  it('a language chosen in the app stays, also when this browser remembers nothing', async () => {
    const layout = await page();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    await layout.clientLoader();
    await real.chooseLanguage(instances[0] as I18n, 'de');
    await layout.clientLoader();
    expect(draw(layout)).toContain('<h1>Projekte</h1>');
  });

  it('a change that arrives once a public page is shown leaves that page’s <html lang> alone', async () => {
    const layout = await page();
    const html = { lang: 'en', dir: 'ltr' };
    vi.stubGlobal('document', { documentElement: html });
    await layout.clientLoader();
    // Picked in the app; the layout has gone before its catalogs arrive.
    await chooseLanguage(instances[0] as I18n, 'es');
    expect(instances[0]?.language).toBe('es');
    expect(html).toEqual({ lang: 'en', dir: 'ltr' });
  });

  it('the services are made in the language of the app, whatever <html lang> says', async () => {
    stored.value = 'de';
    const layout = await page();
    await layout.clientLoader();
    draw(layout);
    expect(productionServices).toHaveBeenCalledWith('de');
  });
});
