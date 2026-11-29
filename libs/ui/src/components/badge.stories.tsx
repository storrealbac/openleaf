import type { Meta, StoryObj } from '@storybook/react-vite';
import { Badge } from './badge';

const meta = { title: 'UI/Badge', component: Badge, args: { children: 'main' } } satisfies Meta<typeof Badge>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Variants: Story = {
  render: () => (
    <div className="flex gap-2">
      <Badge>main</Badge>
      <Badge variant="secondary">XeLaTeX</Badge>
      <Badge variant="outline">3 warnings</Badge>
      <Badge variant="destructive">1 error</Badge>
    </div>
  ),
};
