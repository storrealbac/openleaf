import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { isLanguage, type Language } from './languages';
import { LanguageSwitcher } from './LanguageSwitcher';
import { initI18n } from './bundled';

/**
 * Each story gets its own i18n instance in the toolbar's language, so
 * switching here does not change the language other stories render in.
 */
function Isolated({ language }: { language: Language }) {
  const [i18n] = useState(() => initI18n(language));
  return (
    <I18nextProvider i18n={i18n}>
      <LanguageSwitcher className="w-40" />
    </I18nextProvider>
  );
}

const meta = {
  title: 'i18n/LanguageSwitcher',
  component: LanguageSwitcher,
  render: (_args, context) => {
    const locale: unknown = context.globals['locale'];
    return <Isolated language={isLanguage(locale) ? locale : 'en'} />;
  },
} satisfies Meta<typeof LanguageSwitcher>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Opens the list and picks Deutsch: the trigger's name, its value and `<html lang>` switch to German. */
export const SwitchToGerman: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(canvas.getByRole('combobox', { name: 'Language' }));
    await userEvent.click(await page.findByRole('option', { name: 'Deutsch' }));
    await waitFor(() => expect(canvas.getByRole('combobox', { name: 'Sprache' })).toHaveTextContent('Deutsch'));
    await waitFor(() => expect(page.queryByRole('listbox')).toBeNull());
    await expect(canvasElement.ownerDocument.documentElement.lang).toBe('de');
  },
};
