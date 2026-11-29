import type { Meta, StoryObj } from '@storybook/react-vite';
import { Progress } from './progress';

const meta = { title: 'UI/Progress', component: Progress, args: { value: 40, 'aria-label': 'Downloading the engine' } } satisfies Meta<typeof Progress>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { render: (args) => <Progress {...args} className="max-w-sm" /> };
