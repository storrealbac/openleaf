/*
 * The project's images for the visual mode's figures (LatexEditorProps.images, M4h).
 *
 * - Only PNG and JPEG files of the project itself, read from the session (readBinary): a blob:
 *   URL of this page, which the editor accepts as an image source. Anything else is null (a PDF
 *   figure, an SVG, a path outside the project, a file that is gone).
 * - One URL per file and content: made the first time it is asked for, kept while the file's
 *   content (its hash) stays the same, shared by every editor and every loader identity.
 * - A changed image: `update(files)` (called with the project's file list whenever it changes)
 *   revokes the URL of every file asked for whose hash changed or that is gone, and then gives a
 *   new loader identity. The editor asks again for every image when the function changes, so
 *   the figure shows the new content; unchanged files answer with their kept URL at once.
 * - `dispose()` (the project closes) revokes every URL. The store still works afterwards (a
 *   React effect may run again), starting empty.
 */

export type ImagesLoader = (path: string) => Promise<string | null>;

/** What this needs of the project: its files (kind and content hash) and their bytes. */
export interface ImageFiles {
  listFiles(): ReadonlyMap<string, { kind: 'text' | 'binary'; hash?: string }>;
  readBinary(path: string): Uint8Array;
}

/** What the browser gives: blob URLs (tests pass their own). */
export interface BlobUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

const browserUrls: BlobUrls = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
};

/** The image type of a path the editor accepts, or null. */
export function imageTypeOf(path: string): 'image/png' | 'image/jpeg' | null {
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  return null;
}

/** A path inside the project, as the editor gives it: relative, no `..`, no scheme. */
function insideProject(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(path)) return false;
  return !path.split('/').some((part) => part === '..' || part === '.' || part === '');
}

export class ProjectImages {
  /** path → the URL made for it and the hash it was made from. */
  private readonly urls = new Map<string, { url: string; hash: string }>();
  private readonly listeners = new Set<() => void>();
  private loader: ImagesLoader;

  constructor(
    private readonly files: ImageFiles,
    private readonly blobs: BlobUrls = browserUrls,
  ) {
    this.loader = this.makeLoader();
  }

  /** The function to give the editors; stable until an image they asked for changes. */
  get = (): ImagesLoader => this.loader;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The URL for `path`, made once per content; null when it cannot be shown. */
  urlFor(path: string): string | null {
    if (!insideProject(path)) return null;
    const type = imageTypeOf(path);
    const entry = this.files.listFiles().get(path);
    if (!type || !entry || entry.kind !== 'binary') return null;
    const hash = entry.hash ?? '';
    const kept = this.urls.get(path);
    if (kept && kept.hash === hash) return kept.url;
    if (kept) {
      this.blobs.revoke(kept.url);
      this.urls.delete(path);
    }
    let bytes: Uint8Array;
    try {
      bytes = this.files.readBinary(path);
    } catch {
      return null;
    }
    const url = this.blobs.create(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    this.urls.set(path, { url, hash });
    return url;
  }

  /**
   * The project's files changed: the URL of each image asked for whose content changed or that
   * is gone is revoked, and when there was one the loader changes identity (the editors ask again).
   */
  update(files: ReadonlyMap<string, { kind: 'text' | 'binary'; hash?: string }>): void {
    let changed = false;
    for (const [path, kept] of [...this.urls]) {
      const entry = files.get(path);
      if (entry && entry.kind === 'binary' && (entry.hash ?? '') === kept.hash) continue;
      this.blobs.revoke(kept.url);
      this.urls.delete(path);
      changed = true;
    }
    if (!changed) return;
    this.loader = this.makeLoader();
    for (const l of [...this.listeners]) l();
  }

  /** The project closes: every URL is revoked. */
  dispose(): void {
    for (const { url } of this.urls.values()) this.blobs.revoke(url);
    this.urls.clear();
  }

  private makeLoader(): ImagesLoader {
    return (path) => Promise.resolve(this.urlFor(path));
  }
}
