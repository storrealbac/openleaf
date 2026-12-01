// The language a project without one is spell-checked in: the app's, also when <html lang> is another page's (formal
// review, shell-bootstrap cx6).
import type * as Application from '@core/application';
import { afterEach, expect, it, vi } from 'vitest';
import { productionServices } from '../app/composition/production';

const createApp = vi.hoisted(() => vi.fn<typeof Application.createApp>(() => ({}) as Application.App));
vi.mock('@core/application', async (original) => ({ ...(await original<typeof Application>()), createApp }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('the app opened in English on a page whose <html lang> is still Spanish checks English', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // this build has no address for the TeX files
  vi.stubGlobal('document', { documentElement: { lang: 'es' } });
  productionServices('en');
  expect(createApp.mock.calls[0]?.[0].spellLanguage).toBe('en-US');
});
