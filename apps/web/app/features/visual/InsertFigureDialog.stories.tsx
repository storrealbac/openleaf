import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { withApp } from '../story-support';
import { InsertFigureDialogView, type InsertFigureDialogViewProps } from './InsertFigureDialog';
import type { Insertion } from './insert-latex';

// "Insert figure" (M4h, Task 8), in each state: the project's images to choose from, none yet,
// graphicx missing, errors said next to their fields, a label that exists already, an upload, a
// name that exists (replace?), a name LaTeX cannot read. The play functions find controls by
// their data attributes, so that they work in every language.

/** A preview image: a coloured square with a shape, as an SVG data URL. */
const picture = (fill: string, shape: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120" viewBox="0 0 160 120"><rect width="160" height="120" fill="${fill}"/>${shape}</svg>`)}`;

const IMAGES = [
  { path: 'figures/quokka.png', url: picture('#d9c2a3', '<circle cx="80" cy="64" r="34" fill="#7a5c3e"/>') },
  { path: 'figures/results-2025.jpg', url: picture('#cfe3f1', '<rect x="24" y="70" width="20" height="36" fill="#2f6f9f"/><rect x="58" y="44" width="20" height="62" fill="#2f6f9f"/><rect x="92" y="24" width="20" height="82" fill="#2f6f9f"/>') },
  { path: 'plots/error-rates.pdf', url: null },
  { path: 'logo.png', url: picture('#1f2937', '<path d="M40 90 L80 30 L120 90 Z" fill="#fbbf24"/>') },
];

const LABELS: ReadonlyMap<string, string> = new Map([
  ['sec:intro', 'main.tex'],
  ['fig:results', 'chapters/results.tex'],
  ['fig:quokka', 'main.tex'],
]);

type Args = Omit<InsertFigureDialogViewProps, 'open' | 'images'> & { images: InsertFigureDialogViewProps['images'] };

/** The dialog open, with its own open state and image list (an upload adds to it, as the project's files would). */
function Harness(args: Args) {
  const [open, setOpen] = useState(true);
  const [images, setImages] = useState(args.images);
  return (
    <InsertFigureDialogView
      {...args}
      open={open}
      images={images}
      onOpenChange={(o) => {
        setOpen(o);
        args.onOpenChange(o);
      }}
      upload={async (path, file) => {
        await args.upload(path, file);
        setImages((list) => [...list.filter((i) => i.path !== path), { path, url: picture('#bbf7d0', '<circle cx="80" cy="60" r="30" fill="#15803d"/>') }].sort((a, b) => a.path.localeCompare(b.path)));
      }}
    />
  );
}

const meta = {
  title: 'App/Visual editing/Insert figure',
  tags: ['feature'],
  decorators: [withApp({ router: false })],
  args: {
    images: IMAGES,
    labels: LABELS,
    needsGraphicx: false,
    exists: (path: string) => IMAGES.some((i) => i.path === path),
    upload: fn(async () => undefined),
    onInsert: fn(),
    onOpenChange: fn(),
  },
  render: (args: Args) => <Harness {...args} />,
} satisfies Meta<Args>;
export default meta;
type Story = StoryObj<typeof meta>;

const body = (canvasElement: HTMLElement) => canvasElement.ownerDocument.body;
const dialogOf = async (canvasElement: HTMLElement) => within(body(canvasElement)).findByRole('dialog');
const q = <T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string): T => {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`nothing matches ${selector}`);
  return found;
};
const insertedText = (fnArg: unknown): string => {
  const calls = (fnArg as { mock: { calls: [Insertion][] } }).mock.calls;
  return calls.at(-1)?.[0].text ?? '';
};

/** The project's images with their previews (a PDF has none); choosing one suggests its label; Insert inserts. */
export const ChooseAnImage: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(dialog).toHaveAccessibleName();
    await expect(dialog.querySelectorAll('[data-slot="insert-images"] input[type="radio"]')).toHaveLength(4);
    await expect(dialog.querySelectorAll('[data-slot="insert-images"] img')).toHaveLength(3);
    await expect(dialog.querySelector('[data-slot="insert-needs"]')).toBeNull();
    await userEvent.click(q(dialog, 'input[value="figures/results-2025.jpg"]'));
    // The label is suggested from the file's name.
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-label"]').value).toBe('fig:results-2025');
    await userEvent.type(q(dialog, '[data-slot="insert-caption"]'), 'Results of 2025.');
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(args.onInsert).toHaveBeenCalledTimes(1);
    await expect(insertedText(args.onInsert)).toBe(
      '\n\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=0.8\\textwidth]{figures/results-2025.jpg}\n  \\caption{Results of 2025.}\n  \\label{fig:results-2025}\n\\end{figure}\n',
    );
  },
};

/** An image chosen, a smaller width and only "here" and "top": the placement and width follow. */
export const WidthAndPlacement: Story = {
  args: { initial: { path: 'logo.png', width: 50, placement: ['h', 't'] } },
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-width"]').value).toBe('50');
    await expect(q<HTMLInputElement>(dialog, 'input[data-placement="b"]').checked).toBe(false);
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(insertedText(args.onInsert)).toContain('\\begin{figure}[ht]');
    await expect(insertedText(args.onInsert)).toContain('\\includegraphics[width=0.5\\textwidth]{logo.png}');
    // No caption typed: an empty one, with the cursor in it.
    await expect(insertedText(args.onInsert)).toContain('  \\caption{}\n  \\label{fig:logo}');
  },
};

/** A project without images, which does not load graphicx: said in one line; nothing to choose yet. */
export const NoImagesAndNoGraphicx: Story = {
  args: { images: [], needsGraphicx: true },
  play: async ({ canvasElement }) => {
    const dialog = await dialogOf(canvasElement);
    await expect(dialog.querySelector('[data-slot="insert-needs"]')).toHaveAttribute('data-package', 'graphicx');
    await expect(dialog.querySelector('[data-slot="insert-no-images"]')).not.toBeNull();
  },
};

/** Insert with nothing chosen, no placement and a label with a space: each error next to its field; nothing inserted. */
export const Errors: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    for (const p of ['h', 't', 'b', 'p']) await userEvent.click(q(dialog, `input[data-placement="${p}"]`));
    await userEvent.type(q(dialog, '[data-slot="insert-label"]'), 'fig:my figure');
    await userEvent.type(q(dialog, '[data-slot="insert-caption"]'), '50% more');
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(args.onInsert).not.toHaveBeenCalled();
    await waitFor(() => expect(dialog.querySelectorAll('[data-slot="insert-field-error"]')).toHaveLength(4));
    const label = q(dialog, '[data-slot="insert-label"]');
    await expect(label).toHaveAttribute('aria-invalid', 'true');
    // Its error is part of its description.
    const described = (label.getAttribute('aria-describedby') ?? '').split(' ').map((id) => dialog.ownerDocument.getElementById(id));
    await expect(described.some((el) => el?.dataset['slot'] === 'insert-field-error')).toBe(true);
    // The first field said to be wrong (the image) has the focus.
    await expect(q(dialog, '[data-slot="insert-images"] input[type="radio"]')).toHaveFocus();
  },
};

/** A label the project has already: said before inserting, with the file that has it. */
export const DuplicateLabel: Story = {
  args: { initial: { path: 'figures/quokka.png', label: 'fig:results', caption: 'A quokka.' } },
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    const error = q(dialog, '[data-slot="insert-field-error"]');
    await expect(error).toHaveTextContent('chapters/results.tex');
    await userEvent.click(q(dialog, '[data-slot="insert-submit"]'));
    await expect(args.onInsert).not.toHaveBeenCalled();
    await expect(q(dialog, '[data-slot="insert-label"]')).toHaveFocus();
  },
};

/** An upload goes into figures/ and is chosen; its label is suggested from its name. */
export const Upload: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'new-plot.png', { type: 'image/png' });
    await userEvent.upload(q<HTMLInputElement>(dialog, '[data-testid="insert-figure-upload-input"]'), file);
    await expect(args.upload).toHaveBeenCalledWith('figures/new-plot.png', file);
    await waitFor(() => expect(q<HTMLInputElement>(dialog, 'input[value="figures/new-plot.png"]').checked).toBe(true));
    await expect(q<HTMLInputElement>(dialog, '[data-slot="insert-label"]').value).toBe('fig:new-plot');
  },
};

/** An upload whose name exists: the file tree's question, "Replace …?"; nothing is uploaded until confirmed. */
export const UploadReplaces: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    const file = new File([new Uint8Array([1, 2, 3])], 'quokka.png', { type: 'image/png' });
    await userEvent.upload(q<HTMLInputElement>(dialog, '[data-testid="insert-figure-upload-input"]'), file);
    const confirm = await within(body(canvasElement)).findByRole('alertdialog');
    await expect(confirm).toHaveTextContent('figures/quokka.png');
    await expect(args.upload).not.toHaveBeenCalled();
  },
};

/** A name LaTeX cannot read, and a folder outside the project: said in words, nothing uploaded. */
export const UploadRefused: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    const input = q<HTMLInputElement>(dialog, '[data-testid="insert-figure-upload-input"]');
    await userEvent.upload(input, new File([new Uint8Array([1])], 'plot#1.png', { type: 'image/png' }));
    await expect(q(dialog, '[data-slot="insert-upload-error"]')).toHaveTextContent('plot#1.png');
    await expect(args.upload).not.toHaveBeenCalled();
    const folder = q<HTMLInputElement>(dialog, '[data-slot="insert-folder"]');
    await userEvent.clear(folder);
    await userEvent.type(folder, '../outside');
    await userEvent.upload(input, new File([new Uint8Array([1])], 'plot.png', { type: 'image/png' }));
    await expect(folder).toHaveAttribute('aria-invalid', 'true');
    await expect(args.upload).not.toHaveBeenCalled();
  },
};

/** Cancel closes without inserting. */
export const Cancel: Story = {
  play: async ({ canvasElement, args }) => {
    const dialog = await dialogOf(canvasElement);
    await userEvent.click(q(dialog, '[data-slot="insert-cancel"]'));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
    await expect(args.onInsert).not.toHaveBeenCalled();
  },
};
