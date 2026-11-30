import type { Meta, StoryObj } from '@storybook/react-vite';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

const meta = { title: 'UI/Select', component: Select } satisfies Meta<typeof Select>;
export default meta;
type Story = StoryObj<typeof meta>;

const engines = [
  { label: 'pdfLaTeX', value: 'pdflatex' },
  { label: 'XeLaTeX', value: 'xelatex' },
  { label: 'LuaLaTeX', value: 'lualatex' },
];
export const Engine: Story = {
  render: () => (
    <Select items={engines} defaultValue="pdflatex">
      <SelectTrigger aria-label="Engine" className="w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {engines.map((e) => (
          <SelectItem key={e.value} value={e.value}>
            {e.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ),
};
