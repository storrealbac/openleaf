import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter, Route, Routes } from 'react-router';
import Landing from '../../routes/landing';
import Privacy from '../../routes/privacy';
import PublicLayout from '../../routes/public-layout';
import { withApp } from '../story-support';

function Page({ page, locale }: { page: 'landing' | 'privacy'; locale: string }) {
  const prefix = locale === 'en' ? '' : `/${locale}`;
  const path = page === 'landing' ? prefix || '/' : `${prefix}/privacy`;
  return (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<PublicLayout />}>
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
  // withApp gives the theme; the public pages bring their own router and i18n (from the URL).
  decorators: [withApp({ router: false })],
  render: (args, context) => <Page page={args.page} locale={String(context.globals['locale'] ?? 'en')} />,
  args: { page: 'landing', locale: 'en' },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LandingPage: Story = {};
export const PrivacyPage: Story = { args: { page: 'privacy' } };
