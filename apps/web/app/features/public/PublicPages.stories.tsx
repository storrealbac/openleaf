import { isLanguage } from '@lib/i18n';
import { bundledCatalogs } from '@lib/i18n/bundled';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter, Route, Routes } from 'react-router';
import Landing from '../../routes/landing';
import Privacy from '../../routes/privacy';
import { PublicI18n, PublicShell } from '../../routes/public-layout';
import { withApp } from '../story-support';
import { PUBLIC_NAMESPACES } from './i18n';

function Page({ page, locale }: { page: 'landing' | 'privacy'; locale: string }) {
  const language = isLanguage(locale) ? locale : 'en';
  const prefix = language === 'en' ? '' : `/${language}`;
  const path = page === 'landing' ? prefix || '/' : `${prefix}/privacy`;
  // What the layout's build-time loader gives the page in the app.
  const data = { language, catalogs: bundledCatalogs(language, PUBLIC_NAMESPACES) };
  return (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          element={
            <PublicI18n data={data}>
              <PublicShell />
            </PublicI18n>
          }
        >
          <Route path="/" element={<Landing />} />
          <Route path="/:lang" element={<Landing />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/:lang/privacy" element={<Privacy />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

const meta = {
  title: 'App/PublicPages',
  component: Page,
  tags: ['feature'],
  parameters: { layout: 'fullscreen' },
  // withApp gives the theme; the public pages bring their own router and i18n (from the URL's language).
  decorators: [withApp({ router: false })],
  render: (args, context) => <Page page={args.page} locale={String(context.globals['locale'] ?? 'en')} />,
  args: { page: 'landing', locale: 'en' },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LandingPage: Story = {};
export const PrivacyPage: Story = { args: { page: 'privacy' } };
