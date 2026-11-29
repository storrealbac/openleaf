import type { Meta, StoryObj } from '@storybook/react-vite';
import { ScrollArea } from './scroll-area';

const meta = { title: 'UI/ScrollArea', component: ScrollArea } satisfies Meta<typeof ScrollArea>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Log: Story = {
  render: () => (
    <ScrollArea className="h-40 w-72 rounded-md border">
      <div className="p-3 font-mono text-xs">
        {Array.from({ length: 30 }, (_, i) => (
          <div key={i}>({i + 1}) Overfull \hbox in paragraph</div>
        ))}
      </div>
    </ScrollArea>
  ),
};
