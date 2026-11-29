import type { Meta, StoryObj } from '@storybook/react-vite';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from './command';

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
