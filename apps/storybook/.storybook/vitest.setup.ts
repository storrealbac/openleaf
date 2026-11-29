// Runs before every story file in the Vitest projects (storybook-light, storybook-dark).
// After each story test passes, compare a screenshot of the page with the stored reference.
import { afterEach, beforeAll, expect, inject } from 'vitest';
import { page } from 'vitest/browser';

declare module 'vitest' {
  export interface ProvidedContext {
    theme: 'light' | 'dark';
    locale: 'en' | 'es' | 'de' | 'fr';
    compareScreenshots: boolean;
  }
}

beforeAll(() => {
  // Stable pixels: no animations, transitions or blinking carets.
  const style = document.createElement('style');
  style.textContent =
    '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }';
  document.head.append(style);
});

afterEach(async ({ task }) => {
  if (!inject('compareScreenshots')) return;
  if (task.result?.state === 'fail') return;
  await document.fonts.ready;
  const locale = inject('locale');
  const name = `${task.name}${locale === 'en' ? '' : `-${locale}`}-${inject('theme')}`.replace(/[^A-Za-z0-9_-]+/g, '-');
  await expect(page.elementLocator(document.body)).toMatchScreenshot(name);
});
