import { withThemeByClassName } from '@storybook/addon-themes';
import type { Decorator, Preview } from '@storybook/react-vite';
import { supportedLanguages, type Language } from '@lib/i18n';
import { initI18n } from '@lib/i18n/bundled';
import { I18nextProvider } from 'react-i18next';
import './storybook.css';

const i18nInstances = new Map(supportedLanguages.map((lng) => [lng, initI18n(lng)]));

/** Every story renders inside the app's i18n provider, in the toolbar's language. */
const withI18n: Decorator = (Story, context) => {
  const lng = (context.globals['locale'] as Language | undefined) ?? 'en';
  const i18n = i18nInstances.get(lng) ?? i18nInstances.get('en');
  if (typeof document !== 'undefined') document.documentElement.lang = lng;
  return i18n ? (
    <I18nextProvider i18n={i18n}>
      <Story />
    </I18nextProvider>
  ) : (
    <Story />
  );
};

const preview: Preview = {
  decorators: [
    withI18n,
    // Light and dark follow a `dark` class on <html>, as in the app.
    withThemeByClassName({ themes: { light: '', dark: 'dark' }, defaultTheme: 'light' }),
  ],
  globalTypes: {
    locale: {
      description: 'UI language',
      toolbar: { title: 'Language', icon: 'globe', items: [...supportedLanguages], dynamicTitle: true },
    },
  },
  initialGlobals: { locale: 'en', theme: 'light' },
  parameters: {
    layout: 'padded',
    // Accessibility violations fail the story's test (axe-core via @storybook/addon-a11y).
    a11y: { test: 'error' },
    controls: { matchers: { color: /(background|color)$/i, date: /Date$/i } },
  },
};

export default preview;
