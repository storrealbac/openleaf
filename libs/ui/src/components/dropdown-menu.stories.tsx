import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './dropdown-menu';

const meta = { title: 'UI/DropdownMenu', component: DropdownMenu } satisfies Meta<typeof DropdownMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>Export</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Download PDF</DropdownMenuItem>
        <DropdownMenuItem>Download zip</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem>Copy log</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
};
