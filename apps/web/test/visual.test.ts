// The visual mode's app side (app/features/visual, M4h): the project's images for figures, the
// shared formula loader, and the format state the toolbar reads. The screens are tested as
// stories and end to end (tests/e2e/130 to 137); the keys and the folding in visual-keys.test.ts.
import { describe, expect, it } from 'vitest';
import { FormatStates } from '../app/features/visual/format-state';
import { ProjectImages, imageTypeOf, type BlobUrls, type ImageFiles } from '../app/features/visual/images';
import { MathLoading } from '../app/features/visual/math';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// ---------------------------------------------------------------------------------------
// Images

type Entry = { kind: 'text' | 'binary'; hash?: string };

function project(files: Record<string, Entry & { bytes?: Uint8Array }>) {
  const state = new Map(Object.entries(files));
  const reads: string[] = [];
  const port: ImageFiles = {
    listFiles: () => new Map([...state].map(([p, e]) => [p, { kind: e.kind, ...(e.hash === undefined ? {} : { hash: e.hash }) }])),
    readBinary: (path) => {
      reads.push(path);
      const e = state.get(path);
      if (!e || e.kind !== 'binary') throw new Error(`no binary file ${path}`);
      return e.bytes ?? new Uint8Array([1, 2, 3]);
    },
  };
  return { port, state, reads, list: () => port.listFiles() };
}

function blobs() {
  let n = 0;
  const live = new Set<string>();
  const types: string[] = [];
  const urls: BlobUrls = {
    create: (blob) => {
      types.push(blob.type);
      const url = `blob:test/${++n}`;
      live.add(url);
      return url;
    },
    revoke: (url) => {
      live.delete(url);
    },
  };
  return { urls, live, types, made: () => n };
}

describe('ProjectImages', () => {
  it('answers a blob URL for a PNG or JPEG of the project, made once per file', async () => {
    const p = project({ 'img/cat.png': { kind: 'binary', hash: 'a' }, 'photo.JPG': { kind: 'binary', hash: 'b' }, 'shot.jpeg': { kind: 'binary', hash: 'c' } });
    const b = blobs();
    const images = new ProjectImages(p.port, b.urls);
    const load = images.get();
    const first = await load('img/cat.png');
    expect(first).toBe('blob:test/1');
    expect(await load('img/cat.png')).toBe(first);
    expect(await load('photo.JPG')).toBe('blob:test/2');
    expect(await load('shot.jpeg')).toBe('blob:test/3');
    expect(b.types).toEqual(['image/png', 'image/jpeg', 'image/jpeg']);
    expect(p.reads).toEqual(['img/cat.png', 'photo.JPG', 'shot.jpeg']);
    // The same loader identity while nothing changed.
    expect(images.get()).toBe(load);
  });

  it('answers null for what it cannot show, and reads nothing for it', async () => {
    const p = project({
      'fig.pdf': { kind: 'binary', hash: 'a' },
      'fig.svg': { kind: 'binary', hash: 'b' },
      'notes.png': { kind: 'text' },
      'ok.png': { kind: 'binary', hash: 'c' },
    });
    const b = blobs();
    const load = new ProjectImages(p.port, b.urls).get();
    for (const path of ['fig.pdf', 'fig.svg', 'notes.png', 'missing.png', '../ok.png', '/ok.png', './ok.png', 'a//ok.png', 'https://example.test/x.png', 'C:\\ok.png', '']) {
      expect(await load(path), path).toBeNull();
    }
    expect(p.reads).toEqual([]);
    expect(b.made()).toBe(0);
  });

  it('a changed image: its URL is revoked, the loader changes identity, the next answer is a new URL', async () => {
    const p = project({ 'a.png': { kind: 'binary', hash: 'h1' }, 'b.png': { kind: 'binary', hash: 'x' } });
    const b = blobs();
    const images = new ProjectImages(p.port, b.urls);
    let told = 0;
    images.subscribe(() => told++);
    const before = images.get();
    const a1 = await before('a.png');
    const b1 = await before('b.png');

    // A change to a file nobody asked for, or no change at all: same loader, nothing revoked.
    p.state.set('c.png', { kind: 'binary', hash: 'new' });
    images.update(p.list());
    expect(images.get()).toBe(before);
    expect(told).toBe(0);

    p.state.set('a.png', { kind: 'binary', hash: 'h2' });
    images.update(p.list());
    expect(told).toBe(1);
    const after = images.get();
    expect(after).not.toBe(before);
    expect(b.live.has(a1 ?? '')).toBe(false);
    const a2 = await after('a.png');
    expect(a2).not.toBe(a1);
    expect(b.live.has(a2 ?? '')).toBe(true);
    // The unchanged image keeps its URL across identities.
    expect(await after('b.png')).toBe(b1);
  });

  it('a removed image: revoked, and null afterwards', async () => {
    const p = project({ 'a.png': { kind: 'binary', hash: 'h' } });
    const b = blobs();
    const images = new ProjectImages(p.port, b.urls);
    const url = await images.get()('a.png');
    p.state.delete('a.png');
    images.update(p.list());
    expect(b.live.has(url ?? '')).toBe(false);
    expect(await images.get()('a.png')).toBeNull();
  });

  it('revokes every URL when the project closes, and still works afterwards', async () => {
    const p = project({ 'a.png': { kind: 'binary', hash: 'h' }, 'b.jpg': { kind: 'binary', hash: 'i' } });
    const b = blobs();
    const images = new ProjectImages(p.port, b.urls);
    await images.get()('a.png');
    await images.get()('b.jpg');
    expect(b.live.size).toBe(2);
    images.dispose();
    expect(b.live.size).toBe(0);
    expect(await images.get()('a.png')).toBe('blob:test/3');
  });

  it('a file that cannot be read is null, not an error', async () => {
    const p = project({ 'a.png': { kind: 'binary', hash: 'h' } });
    p.port.readBinary = () => {
      throw new Error('gone');
    };
    expect(await new ProjectImages(p.port, blobs().urls).get()('a.png')).toBeNull();
  });

  it('knows the two image types the editor is given', () => {
    expect(imageTypeOf('x.PNG')).toBe('image/png');
    expect(imageTypeOf('x.jpg')).toBe('image/jpeg');
    expect(imageTypeOf('x.jpeg')).toBe('image/jpeg');
    expect(imageTypeOf('x.gif')).toBeNull();
    expect(imageTypeOf('x.png.pdf')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------
// The formula loader

const renderer = (log: string[] = []) => ({
  render(tex: string, opts: { display: boolean; macros: string }) {
    log.push(`${tex}|${String(opts.display)}|${opts.macros}`);
    return null;
  },
});

describe('MathLoading', () => {
  it('imports nothing until asked, then once for every caller, with a stable identity', async () => {
    let imports = 0;
    const math = new MathLoading(() => {
      imports++;
      return Promise.resolve(renderer());
    });
    const loader = math.getLoader();
    await flush();
    expect(imports).toBe(0);
    expect(math.getStatus()).toBe('idle');
    const [a, b] = await Promise.all([loader(), loader()]);
    expect(a).toBe(b);
    expect(await math.getChatLoader()()).toBeDefined();
    expect(imports).toBe(1);
    expect(math.getStatus()).toBe('ready');
    expect(math.getLoader()).toBe(loader);
  });

  it('tells its listeners after the call, never during it', async () => {
    const math = new MathLoading(() => Promise.resolve(renderer()));
    const seen: string[] = [];
    math.subscribe(() => seen.push(math.getStatus()));
    const pending = math.getLoader()();
    expect(seen).toEqual([]);
    await pending;
    await flush();
    expect(seen.at(-1)).toBe('ready');
  });

  it('a failure: formulas stay source; a retry gives new identities, which import again', async () => {
    let imports = 0;
    const math = new MathLoading(() => {
      imports++;
      return imports === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(renderer());
    });
    const first = math.getLoader();
    const firstChat = math.getChatLoader();
    await expect(first()).rejects.toThrow('offline');
    expect(math.getStatus()).toBe('failed');
    // The same identity does not ask again (the editor calls it once anyway).
    await expect(first()).rejects.toThrow('offline');
    expect(imports).toBe(1);
    math.retry();
    expect(math.getLoader()).not.toBe(first);
    expect(math.getChatLoader()).not.toBe(firstChat);
    expect(math.getStatus()).toBe('idle');
    await math.getLoader()();
    expect(imports).toBe(2);
    expect(math.getStatus()).toBe('ready');
    // A retry while not failed changes nothing.
    const now = math.getLoader();
    math.retry();
    expect(math.getLoader()).toBe(now);
  });

  it('gives the chat the same renderer, without the preamble definitions it has none of', async () => {
    const log: string[] = [];
    const math = new MathLoading(() => Promise.resolve(renderer(log)));
    const chat = await math.getChatLoader()();
    chat.render('x^2', { display: true, macros: { R: '\\mathbb{R}' } });
    expect(log).toEqual(['x^2|true|']);
  });
});

// ---------------------------------------------------------------------------------------
// The format state

describe('FormatStates', () => {
  it('stores a report at once and tells its listeners afterwards, once per burst', async () => {
    const states = new FormatStates();
    let told = 0;
    states.subscribe(() => told++);
    const bold = { bold: true, italic: false, heading: 'text', list: null } as const;
    states.report('main.tex', bold);
    states.report('main.tex', { ...bold, italic: true });
    states.report('other.tex', bold);
    expect(told).toBe(0);
    expect(states.get('main.tex')).toEqual({ ...bold, italic: true });
    expect(states.get('other.tex')).toBe(bold);
    expect(states.get(null)).toBeNull();
    expect(states.get('nothing.tex')).toBeNull();
    await flush();
    expect(told).toBe(1);
  });
});
