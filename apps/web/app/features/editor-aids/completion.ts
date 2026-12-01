import type { BibEntry, IndexedLabel, ProjectIndex } from '@core/application';
import type { CompletionItem, CompletionSource } from '@lib/editor';

const DETAIL_MAX = 120;
const INFO_MAX = 400;
const GRAPHICS = /\.(png|jpe?g|pdf|eps)$/i;
const TEX = /\.tex$/i;
const BIB = /\.bib$/i;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;

export function plain(text: string, max: number): string {
  const one = text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

export function familyName(name: string): string {
  const comma = name.indexOf(',');
  if (comma > 0) return name.slice(0, comma).trim();
  const words = name.trim().split(/\s+/);
  return words[words.length - 1] ?? name;
}

function authorsShort(authors: readonly string[]): string {
  const names = authors.filter((a) => a !== 'et al.').map(familyName);
  if (names.length === 0) return '';
  if (names.length === 1 && authors.length === 1) return names[0] ?? '';
  if (names.length === 2 && authors.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names[0]} et al.`;
}

export function citationItem(e: BibEntry & { path: string }): CompletionItem {
  const who = authorsShort(e.authors);
  const head = [who, e.year].filter((p): p is string => p !== null && p !== '').join(', ');
  const detail = plain([head, e.title ?? ''].filter((p) => p !== '').join(head && e.title ? '. ' : ''), DETAIL_MAX);
  const info = plain([e.authors.join('; '), `@${e.type}`, `${e.path}:${e.line}`].filter((p) => p !== '').join(' · '), INFO_MAX);
  const item: CompletionItem = { label: e.key };
  if (detail) item.detail = detail;
  item.info = info;
  return item;
}

export function labelItem(l: IndexedLabel): CompletionItem {
  const item: CompletionItem = { label: l.key, info: `${l.path}:${l.line}` };
  const context = plain(l.context, DETAIL_MAX);
  if (context) item.detail = context;
  return item;
}

type FileKind = 'graphics' | 'tex' | 'bib';
type IndexedFile = { path: string; kind: 'text' | 'binary' };

const wanted: Record<FileKind, (f: IndexedFile) => boolean> = {
  graphics: (f) => f.kind === 'binary' && GRAPHICS.test(f.path),
  tex: (f) => f.kind === 'text' && TEX.test(f.path),
  bib: (f) => f.kind === 'text' && BIB.test(f.path),
};

const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

class Derived<From, To> {
  private from: From | null = null;
  private to: readonly To[] = [];
  constructor(private readonly make: (from: From) => readonly To[]) {}
  get(from: From): readonly To[] {
    if (from !== this.from) {
      this.to = Object.freeze(this.make(from));
      this.from = from;
    }
    return this.to;
  }
}

export class ProjectCompletion implements CompletionSource {
  private readonly labelList = new Derived<readonly IndexedLabel[], CompletionItem>((ls) => ls.map(labelItem));
  private readonly citationList = new Derived<readonly (BibEntry & { path: string })[], CompletionItem>((es) => es.map(citationItem));
  private readonly fileLists = {
    graphics: new Derived<readonly IndexedFile[], CompletionItem>((fs) => fileItems(fs, 'graphics', null)),
    tex: new Derived<readonly IndexedFile[], CompletionItem>((fs) => fileItems(fs, 'tex', null)),
    bib: new Derived<readonly IndexedFile[], CompletionItem>((fs) => fileItems(fs, 'bib', null)),
  };
  private readonly texWithout = new Map<string, Derived<readonly IndexedFile[], CompletionItem>>();
  private readonly views = new Map<string, CompletionSource>();
  private lastFiles: readonly IndexedFile[] | null = null;

  constructor(private readonly index: ProjectIndex) {}

  start(): () => void {
    return this.index.onChange(() => {
      const files = this.index.files();
      if (files !== this.lastFiles) {
        this.lastFiles = files;
        const paths = new Set(files.map((f) => f.path));
        for (const path of [...this.texWithout.keys()]) if (!paths.has(path)) this.texWithout.delete(path);
        for (const path of [...this.views.keys()]) if (!paths.has(path)) this.views.delete(path);
      }
    });
  }

  labels(): readonly CompletionItem[] {
    return this.labelList.get(this.index.labels());
  }

  citations(): readonly CompletionItem[] {
    return this.citationList.get(this.index.citations());
  }

  files(kind: FileKind): readonly CompletionItem[] {
    return this.fileLists[kind].get(this.index.files());
  }

  forFile(path: string): CompletionSource {
    let view = this.views.get(path);
    if (!view) {
      view = {
        labels: () => this.labels(),
        citations: () => this.citations(),
        files: (kind) => (kind === 'tex' ? this.texFilesWithout(path) : this.files(kind)),
      };
      this.views.set(path, view);
    }
    return view;
  }

  private texFilesWithout(path: string): readonly CompletionItem[] {
    const files = this.index.files();
    if (!files.some((f) => f.path === path && wanted.tex(f))) return this.files('tex');
    let list = this.texWithout.get(path);
    if (!list) {
      list = new Derived((fs) => fileItems(fs, 'tex', path));
      this.texWithout.set(path, list);
    }
    return list.get(files);
  }
}

function fileItems(files: readonly IndexedFile[], kind: FileKind, without: string | null): CompletionItem[] {
  return files
    .filter((f) => wanted[kind](f) && f.path !== without)
    .map((f) => f.path)
    .sort(byPath)
    .map((path) => ({ label: path }));
}
