// The editor's layout (app/routes/app-layout.tsx): its translations load before it draws anything, and the language they
// are in (formal review, shell-bootstrap). The screens themselves are tested end to end.
import type * as I18nModule from '@lib/i18n';
import { useT, type LanguageStorage } from '@lib/i18n';
import type { i18n as I18n } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Layout from '../app/routes/app-layout';

const loadI18n = vi.hoisted(() => vi.fn<typeof I18nModule.loadI18n>());
vi.mock('@lib/i18n', async (original) => ({ ...(await original<typeof I18nModule>()), loadI18n }));
vi.mock('../app/composition/production', () => ({ productionServices: () => ({}) }));

const real = await vi.importActual<typeof I18nModule>('@lib/i18n');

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
