import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { imageSource, usableUrl, widthFraction } from '../src/visual/figures';
import { frames, mount } from './mount';
import { at, cursor, drawnText, isHidden, recordingBinding } from './visual-helpers';

/*
 * Figures in the visual mode (M4h Part 2, Task 6): `\includegraphics` drawn as the project's
 * image through the `images` prop, `\caption`, `\centering` and `\label` in a figure. The rules
 * are at the top of src/visual/figures.ts. Written without being run (see the task's report):
 * the organizer runs them.
 */

/** A PNG of `width` × `height` pixels, as a blob: URL of this page (what the app gives). */
async function pngUrl(width = 200, height = 100): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no 2d context');
  context.fillStyle = '#2b8a3e';
  context.fillRect(0, 0, width, height);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no blob'))), 'image/png'));
  return URL.createObjectURL(blob);
}

/** A stand-in for the app's `images`: the files it has, and every path it was asked for. */
function project(files: Readonly<Record<string, string | null>>, opts: { never?: boolean } = {}) {
  const calls: string[] = [];
  const images = (path: string): Promise<string | null> => {
    calls.push(path);
    if (opts.never) return new Promise<string | null>(() => undefined);
    return Promise.resolve(files[path] ?? null);
  };
  return { images, calls };
}

async function visual(text: string, props: Parameters<typeof mount>[0] = {}, size: Parameters<typeof mount>[1] = { height: 500 }) {
  const m = await mount({ initialText: text, mode: 'visual', ...props }, size);
  await cursor(m.view, m.view.state.doc.length);
  await frames();
  return m;
}

const figure = (path: string, options = '') => String.raw`\begin{figure}[h]
\centering
\includegraphics${options}{${path}}
\caption{A cat}
\label{fig:cat}
\end{figure}
end`;

const imageIn = (view: { contentDOM: HTMLElement }) => view.contentDOM.querySelector<HTMLImageElement>('.cm-ol-visual-figure img');
const placeholderIn = (view: { contentDOM: HTMLElement }) => view.contentDOM.querySelector('.cm-ol-visual-imagePlaceholder')?.textContent ?? null;

describe('an image the project has', () => {
  it('is drawn in place of its line, as wide as the text times the width option, from the URL the app gave', async () => {
    const url = await pngUrl(200, 100);
    const p = project({ 'img/cat.png': url });
    const { view } = await visual(figure('img/cat.png', '[width=0.5\\textwidth]'), { images: p.images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
    const img = imageIn(view) as HTMLImageElement;
    expect(img.loading).toBe('lazy');
    expect(img.decoding).toBe('async');
    expect(img.alt).toBe('Image: img/cat.png');
    const box = img.parentElement as HTMLElement;
    expect(box.style.width).toBe('50%');
    // Once loaded, the box takes the image's own shape.
    await expect.poll(() => box.style.aspectRatio.replace(/\s/g, '')).toBe('200/100');
    expect(p.calls).toEqual(['img/cat.png']);
    const line = view.state.doc.lineAt(at(view, '\\includegraphics'));
    expect(isHidden(view, line.from, line.to)).toBe(true);
    // Never wider than the text.
    expect(box.getBoundingClientRect().width).toBeLessThanOrEqual(view.contentDOM.getBoundingClientRect().width);
  });

  it('without a width option: its natural width, never wider than the text', async () => {
    const url = await pngUrl(4000, 1000);
    const { view } = await visual(figure('wide.png'), { images: project({ 'wide.png': url }).images });
    await expect.poll(() => imageIn(view)?.complete && (imageIn(view)?.naturalWidth ?? 0) > 0).toBe(true);
    const box = imageIn(view)?.parentElement as HTMLElement;
    await expect.poll(() => box.style.width).toBe('min(100%, 4000px)');
    expect(box.getBoundingClientRect().width).toBeLessThanOrEqual(view.contentDOM.getBoundingClientRect().width);
  });

  it('reserves its place before the image arrives (the text moves once at most)', async () => {
    const p = project({}, { never: true });
    const { view } = await visual(figure('reserved-only.png', '[width=\\linewidth]'), { images: p.images });
    await expect.poll(() => p.calls).toEqual(['reserved-only.png']);
    const box = view.contentDOM.querySelector<HTMLElement>('.cm-ol-visual-imageBox');
    expect(box?.style.width).toBe('100%');
    expect(box?.style.aspectRatio.replace(/\s/g, '')).toBe('4/3');
    expect(box?.getBoundingClientRect().height ?? 0).toBeGreaterThan(0);
    expect(box?.getAttribute('aria-label')).toBe('Image: reserved-only.png');
    expect(imageIn(view)).toBeNull();
  });

  it('resolves a path without an extension as LaTeX does: .pdf, .png, .jpg, .jpeg, the first found', async () => {
    const url = await pngUrl();
    const png = project({ 'img/dog.png': url });
    const { view } = await visual(figure('img/dog'), { images: png.images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
    expect(png.calls).toEqual(['img/dog.pdf', 'img/dog.png']);
    // A PDF found first is the one LaTeX uses: a placeholder, and nothing more is asked.
    const pdf = project({ 'plot.pdf': url, 'plot.png': url });
    const second = await visual(figure('plot'), { images: pdf.images });
    await expect.poll(() => placeholderIn(second.view)).toBe('PDF, not previewed: plot');
    expect(pdf.calls).toEqual(['plot.pdf']);
    expect(imageIn(second.view)).toBeNull();
  });

  it('strips a leading ./ and asks for the path relative to the project root', async () => {
    const p = project({});
    await visual(figure('./img/x.jpg'), { images: p.images });
    await expect.poll(() => p.calls).toEqual(['img/x.jpg']);
  });
});

describe('what is shown instead of an image', () => {
  it.each([
    ['a PDF', 'fig.pdf', {}, 'PDF, not previewed: fig.pdf', []],
    ['another type', 'fig.eps', {}, 'Not previewed: fig.eps', []],
    ['an SVG', 'fig.svg', {}, 'Not previewed: fig.svg', []],
    ['a missing file', 'none.png', {}, 'Not in the project: none.png', ['none.png']],
    ['an absolute path', '/etc/x.png', {}, 'Not in the project: /etc/x.png', []],
    ['a path out of the project', '../x.png', {}, 'Not in the project: ../x.png', []],
    ['a URL', 'https://example.org/x.png', {}, 'Not in the project: https://example.org/x.png', []],
    ['a data: URL from the app', 'data.png', { 'data.png': 'data:image/png;base64,iVBORw0KGgo=' }, 'Could not be shown: data.png', ['data.png']],
    ['another origin’s URL from the app', 'far.png', { 'far.png': 'https://example.org/far.png' }, 'Could not be shown: far.png', ['far.png']],
    ['a javascript: URL from the app', 'js.png', { 'js.png': 'javascript:alert(1)' }, 'Could not be shown: js.png', ['js.png']],
  ] as const)('%s: a quiet placeholder with the file’s name', async (_, path, files, shown, asked) => {
    const p = project(files);
    const { view } = await visual(figure(path), { images: p.images });
    await expect.poll(() => placeholderIn(view)).toBe(shown);
    expect(p.calls).toEqual(asked);
    expect(imageIn(view)).toBeNull();
    expect(view.state.doc.toString()).toBe(figure(path));
  });

  it('a file that fails to load: a placeholder', async () => {
    const broken = URL.createObjectURL(new Blob(['not a png'], { type: 'image/png' }));
    const { view } = await visual(figure('broken.png'), { images: project({ 'broken.png': broken }).images });
    await expect.poll(() => placeholderIn(view)).toBe('Could not be shown: broken.png');
    expect(imageIn(view)).toBeNull();
  });

  it('an app function that throws: as if the file were missing', async () => {
    const images = () => Promise.reject(new Error('offline'));
    const { view } = await visual(figure('x.png'), { images });
    await expect.poll(() => placeholderIn(view)).toBe('Not in the project: x.png');
  });

  it('no `images` prop: placeholders, nothing fetched', async () => {
    const { view } = await visual(figure('x.png'));
    await expect.poll(() => placeholderIn(view)).toBe('Not in the project: x.png');
  });
});

describe('the URLs the editor accepts', () => {
  it('blob: and same-origin URLs only', async () => {
    const blob = URL.createObjectURL(new Blob(['x']));
    expect(usableUrl(blob)).toBe(true);
    expect(usableUrl(`${window.location.origin}/files/a.png`)).toBe(true);
    expect(usableUrl('/files/a.png')).toBe(true);
    expect(usableUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(usableUrl('javascript:alert(1)')).toBe(false);
    expect(usableUrl('https://example.org/a.png')).toBe(false);
    expect(usableUrl('blob:https://example.org/0000')).toBe(false);
    expect(usableUrl('file:///etc/passwd')).toBe(false);
  });

  it('reads the width option and the path as LaTeX would', () => {
    expect(widthFraction(null)).toBeNull();
    expect(widthFraction('width=0.5\\textwidth')).toBe(0.5);
    expect(widthFraction('width=.3\\linewidth, keepaspectratio')).toBe(0.3);
    expect(widthFraction('width=\\columnwidth')).toBe(1);
    expect(widthFraction('width=2\\textwidth')).toBe(1);
    expect(widthFraction('width=5cm')).toBeNull();
    expect(widthFraction('scale=0.5')).toBeNull();
    expect(widthFraction('angle=90')).toBeUndefined();
    expect(widthFraction('width=0\\textwidth')).toBeUndefined();
    expect(imageSource('a/b')).toEqual({ kind: 'ask', candidates: ['a/b.pdf', 'a/b.png', 'a/b.jpg', 'a/b.jpeg'] });
    expect(imageSource('a/B.JPG')).toEqual({ kind: 'ask', candidates: ['a/B.JPG'] });
    expect(imageSource('a/b.PDF')).toEqual({ kind: 'pdf' });
    expect(imageSource('a/b.gif')).toEqual({ kind: 'unknown' });
    expect(imageSource('../b.png')).toEqual({ kind: 'outside' });
  });
});

describe('asking for images', () => {
  it('asks once per path, also for two figures and across redraws', async () => {
    const url = await pngUrl();
    const p = project({ 'same.png': url });
    const text = `${figure('same.png')}\n${figure('same.png')}`;
    const { view } = await visual(text, { images: p.images });
    await expect.poll(() => view.contentDOM.querySelectorAll('.cm-ol-visual-figure img').length).toBe(2);
    // The cursor on the line shows its source; away again, the image is drawn again from the cache.
    const line = view.state.doc.lineAt(at(view, '\\includegraphics'));
    await cursor(view, line.from + 3);
    expect(drawnText(view)).toContain('\\includegraphics{same.png}');
    await cursor(view, view.state.doc.length);
    await expect.poll(() => view.contentDOM.querySelectorAll('.cm-ol-visual-figure img').length).toBe(2);
    expect(p.calls).toEqual(['same.png']);
  });

  it('asks again when the app’s function changes, and stops using the old URLs', async () => {
    const first = await pngUrl(200, 100);
    const second = await pngUrl(100, 100);
    const a = project({ 'x.png': first });
    const b = project({ 'x.png': second });
    const { view, rerender } = await visual(figure('x.png'), { images: a.images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(first);
    const old = imageIn(view) as HTMLImageElement;
    await rerender({ mode: 'visual', images: b.images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(second);
    expect(a.calls).toEqual(['x.png']);
    expect(b.calls).toEqual(['x.png']);
    expect(old.hasAttribute('src')).toBe(false);
    expect(old.isConnected).toBe(false);
  });

  it('stops using its URLs when the editor is destroyed', async () => {
    const url = await pngUrl();
    const { view, screen } = await visual(figure('gone.png'), { images: project({ 'gone.png': url }).images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
    const img = imageIn(view) as HTMLImageElement;
    await screen.unmount();
    expect(img.hasAttribute('src')).toBe(false);
  });

  it('stops using its URL when the cursor shows the line’s source (the widget goes)', async () => {
    const url = await pngUrl();
    const { view } = await visual(figure('src.png'), { images: project({ 'src.png': url }).images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
    const img = imageIn(view) as HTMLImageElement;
    await cursor(view, at(view, '\\includegraphics') + 2);
    expect(imageIn(view)).toBeNull();
    expect(img.hasAttribute('src')).toBe(false);
  });

  it('a hidden editor loads no image until it is shown', async () => {
    const url = await pngUrl();
    const p = project({ 'hidden.png': url });
    const { view, rerender, screen } = await mount({ initialText: figure('hidden.png') }, { height: 400 });
    const box = screen.container.querySelector<HTMLElement>(':scope > div');
    if (!box) throw new Error('no container');
    box.style.display = 'none';
    await frames();
    await rerender({ mode: 'visual', images: p.images });
    await frames();
    await new Promise((r) => setTimeout(r, 100));
    expect(p.calls).toEqual([]);
    expect(view.contentDOM.querySelector('.cm-ol-visual-figure img')).toBeNull();
    box.style.display = '';
    await expect.poll(() => p.calls).toEqual(['hidden.png']);
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
  });

  it('a 300-figure document asks only for the images near the visible area first', async () => {
    const parts: string[] = ['\\documentclass{article}', '\\begin{document}'];
    for (let i = 0; i < 300; i++) parts.push(figure(`figs/f${i}.png`).replace('\nend', `\nText after figure ${i}.`));
    parts.push('\\end{document}');
    const text = parts.join('\n');
    const p = project({});
    const { view } = await mount({ initialText: text, mode: 'visual', images: p.images }, { height: 400 });
    await frames();
    await new Promise((r) => setTimeout(r, 300));
    await frames();
    expect(p.calls.length).toBeGreaterThan(0);
    expect(p.calls.length).toBeLessThanOrEqual(20);
    expect(p.calls[0]).toBe('figs/f0.png');
    // Scrolled to the end: the last ones are asked for, still not all.
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: 'end' }) });
    await expect.poll(() => p.calls).toContain('figs/f299.png');
    expect(p.calls.length).toBeLessThan(300);
    expect(new Set(p.calls).size).toBe(p.calls.length);
  });
});

describe('the figure around the image', () => {
  it('\\caption: a quiet label, its text real and editable; \\centering hidden; \\label keeps its chip', async () => {
    const { view } = await visual(figure('x.png'), { images: project({}).images });
    expect(view.contentDOM.querySelector('.cm-ol-visual-captionLabel')?.textContent).toBe('Caption');
    const caption = view.contentDOM.querySelector('.cm-ol-visual-caption');
    expect(caption?.textContent).toBe('A cat');
    expect(caption?.closest('[contenteditable=false]')).toBeNull();
    expect(drawnText(view)).not.toContain('\\caption');
    expect(drawnText(view)).not.toContain('\\centering');
    expect(view.contentDOM.querySelector('.cm-ol-visual-label')?.textContent).toBe('#fig:cat');
    expect(view.contentDOM.querySelector('.cm-ol-visual-figureCentered')).not.toBeNull();
    // The cursor in the caption shows its source.
    await cursor(view, at(view, 'A cat') + 2);
    expect(drawnText(view)).toContain('\\caption{A cat}');
  });

  it('\\centering outside a figure, or with more on its line, stays source', async () => {
    const { view } = await visual('\\centering\nText\n\\begin{figure}\n\\centering x\n\\end{figure}\nend');
    expect(drawnText(view).match(/\\centering/g)).toHaveLength(2);
  });

  it('a figure without \\centering is not centred', async () => {
    const { view } = await visual('\\begin{figure}\n\\includegraphics{x.png}\n\\end{figure}\nend', { images: project({}).images });
    expect(view.contentDOM.querySelector('.cm-ol-visual-figure')).not.toBeNull();
    expect(view.contentDOM.querySelector('.cm-ol-visual-figureCentered')).toBeNull();
  });

  it('read-only draws the image wherever the cursor is', async () => {
    const url = await pngUrl();
    const { view } = await visual(figure('ro.png'), { readOnly: true, images: project({ 'ro.png': url }).images });
    await cursor(view, at(view, '\\includegraphics') + 2);
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
    expect(drawnText(view)).not.toContain('\\includegraphics');
  });

  it('drawing, the cursor going through and a switch back make no change to the text', async () => {
    const url = await pngUrl();
    const text = figure('t.png', '[width=0.8\\textwidth]');
    const b = recordingBinding(text);
    const { view, rerender, textbox } = await mount({ binding: b.extension }, { height: 400 });
    await expect.poll(() => view.state.doc.toString()).toBe(text);
    const images = project({ 't.png': url }).images;
    await rerender({ binding: b.extension, mode: 'visual', images });
    await expect.poll(() => imageIn(view)?.getAttribute('src')).toBe(url);
    await textbox.click();
    for (let pos = 0; pos <= view.state.doc.length; pos += 7) await cursor(view, pos);
    await rerender({ binding: b.extension, mode: 'source', images });
    await frames();
    expect(view.state.doc.toString()).toBe(text);
    expect(b.changes).toHaveLength(0);
  });
});

describe('what is left as source', () => {
  it.each([
    ['\\includegraphics*', '\\includegraphics*{x.png}'],
    ['no braces', '\\includegraphics x.png'],
    ['a macro as the path', '\\includegraphics{\\figdir/x.png}'],
    ['an empty path', '\\includegraphics{}'],
    ['an option it does not draw', '\\includegraphics[angle=90]{x.png}'],
    ['an option with braces', '\\includegraphics[trim={1 2 3 4}]{x.png}'],
    ['an image inside a line of text', 'Before \\includegraphics{x.png} after'],
    ['an unclosed argument', '\\includegraphics{x.png'],
    ['an empty caption', '\\caption{}'],
  ])('%s', async (_, source) => {
    const p = project({});
    const { view } = await visual(`${source}\n\nend`, { images: p.images });
    await new Promise((r) => setTimeout(r, 50));
    expect(view.contentDOM.querySelector('.cm-ol-visual-figure')).toBeNull();
    expect(view.contentDOM.querySelector('.cm-ol-visual-captionLabel')).toBeNull();
    expect(p.calls).toEqual([]);
    expect(drawnText(view)).toContain(source.split('\n')[0]);
  });
});
