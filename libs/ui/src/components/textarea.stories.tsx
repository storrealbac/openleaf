import type { Meta, StoryObj } from '@storybook/react-vite';
import { Textarea } from './textarea';

const meta = { title: 'UI/Textarea', component: Textarea, args: { 'aria-label': 'Notes', placeholder: 'Write here' } } satisfies Meta<typeof Textarea>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
