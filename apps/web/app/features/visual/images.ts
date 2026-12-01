export type ImagesLoader = (path: string) => Promise<string | null>;

export interface ImageFiles {
  listFiles(): ReadonlyMap<string, { kind: 'text' | 'binary'; hash?: string }>;
  readBinary(path: string): Uint8Array;
}

export interface BlobUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

const browserUrls: BlobUrls = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
};

export function imageTypeOf(path: string): 'image/png' | 'image/jpeg' | null {
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  return null;
}

function insideProject(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(path)) return false;
  return !path.split('/').some((part) => part === '..' || part === '.' || part === '');
}

export class ProjectImages {
  private readonly urls = new Map<string, { url: string; hash: string }>();
  private readonly listeners = new Set<() => void>();
  private loader: ImagesLoader;

  constructor(
    private readonly files: ImageFiles,
    private readonly blobs: BlobUrls = browserUrls,
  ) {
    this.loader = this.makeLoader();
  }

  get = (): ImagesLoader => this.loader;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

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

  dispose(): void {
    for (const { url } of this.urls.values()) this.blobs.revoke(url);
    this.urls.clear();
  }

  private makeLoader(): ImagesLoader {
    return (path) => Promise.resolve(this.urlFor(path));
  }
}
