import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from './command';

const meta = { title: 'UI/Command', component: Command } satisfies Meta<typeof Command>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Palette: Story = {
  render: () => (
    <Command className="max-w-sm rounded-lg border">
      <CommandInput aria-label="Type a command" placeholder="Type a command" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Project">
          <CommandItem>Recompile</CommandItem>
          <CommandItem>Download PDF</CommandItem>
          <CommandItem>Export zip</CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  ),
};

/**
 * The dialog form, used the way callers write it: input and list as direct
 * children, no `<Command>` of their own. Typing filters the list.
 */
export const InDialog: Story = {
  render: () => (
    <CommandDialog open title="Command palette" description="Search for a command">
      <CommandInput placeholder="Type a command" />
      <CommandList>
        <CommandEmpty>No results.</CommandEmpty>
        <CommandGroup heading="Project">
          <CommandItem>Recompile</CommandItem>
          <CommandItem>Download PDF</CommandItem>
          <CommandItem>Export zip</CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement.ownerDocument.body);
    const dialog = await page.findByRole('dialog', { name: 'Command palette' });
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Command palette' }), 'zip');
    await waitFor(() => expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual(['Export zip']));
  },
};
