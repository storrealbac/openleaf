import { checkBibKeys, normalizePath, parseBibEntries, type BibEntry, type BibKeyReport } from '@core/domain';
import type { LinkTarget, ProjectReferences } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { FileLink, ProjectDocument } from '../../shared/ports/project-document';
import type { ReferenceSourcePort, ReferenceSourceRef } from './reference-source-port';
import { ReadOnlyProjectError } from '../../shared/errors';

export class NotLinkedError extends Error {}

export class LinkTargetChangedError extends Error {}

const isNewer = (version: string, than: string): boolean => /^\d+$/.test(version) && /^\d+$/.test(than) && Number(version) > Number(than);

export interface ReferencesHost {
  readonly document: ProjectDocument;
  readonly source: ReferenceSourcePort;
  role(): ProjectRole;
  author(): string;
  now(): number;
  assertOpen(): void;
}

const sameSource = (a: ReferenceSourceRef, b: ReferenceSourceRef): boolean => a.libraryId === b.libraryId && a.collectionId === b.collectionId && a.format === b.format;

type Progress = (done: number, total: number | null) => void;
type Entry = BibEntry & { path: string };

const isBib = (path: string): boolean => /\.bib$/i.test(path);
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const linksKey = (links: ReadonlyMap<string, FileLink>): string => JSON.stringify([...links].sort(([a], [b]) => byCodeUnit(a, b)));

function report(text: string): { entries: number; keys: BibKeyReport } {
  const entries = parseBibEntries(text);
  return { entries: entries.length, keys: checkBibKeys(entries) };
}

export class SessionReferences implements ProjectReferences {
  private readonly listeners = new Set<() => void>();
  private readonly parsed = new Map<string, readonly Entry[]>();
  private all: readonly Entry[] | null = null;
  private lastLinks: string;
  private closed = false;
  private readonly lifetime = new AbortController();
  private editing = new AbortController();
  private readonly unsubscribe: () => void;

  constructor(private readonly host: ReferencesHost) {
    this.lastLinks = linksKey(host.document.fileLinks());
    this.unsubscribe = host.document.onChange((e) => {
      let bib = false;
      for (const path of e.paths) {
        if (isBib(path) || this.parsed.has(path)) {
          this.parsed.delete(path);
          bib = true;
        }
      }
      if (bib) this.all = null;
      const links = linksKey(host.document.fileLinks());
      const linksChanged = links !== this.lastLinks;
      this.lastLinks = links;
      if (bib || linksChanged) this.notify();
    });
  }

  links(): ReadonlyMap<string, FileLink> {
    return this.host.document.fileLinks();
  }

  onChange(listener: () => void): () => void {
    if (!this.closed) this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  entries(): readonly Entry[] {
    if (this.all) return this.all;
    if (this.closed) return [];
    const doc = this.host.document;
    const out: Entry[] = [];
    const paths = [...doc.listFiles()].filter(([path, e]) => e.kind === 'text' && isBib(path)).map(([path]) => path).sort(byCodeUnit);
    for (const path of paths) {
      let list = this.parsed.get(path);
      if (!list) {
        list = Object.freeze(parseBibEntries(doc.readText(path)).map((e) => ({ ...e, path })));
        this.parsed.set(path, list);
      }
      out.push(...list);
    }
    this.all = Object.freeze(out);
    return this.all;
  }

  async link(path: string, source: ReferenceSourceRef, names: { library: string; collection: string | null }, opts: { signal?: AbortSignal; onProgress?: Progress; confirmed?: LinkTarget | null } = {}): Promise<{ entries: number; keys: BibKeyReport }> {
    this.editorsOnly();
    const target = normalizePath(path);
    if (!isBib(target)) throw new Error(`a linked file must be a .bib file: ${target}`);
    this.notBinary(target);
    const doc = this.host.document;
    const there = (): LinkTarget | null => {
      const id = doc.fileIds().get(target);
      return id === undefined ? null : { id, link: doc.fileLinks().get(target) ?? null };
    };
    const decided = opts.confirmed === undefined ? there() : opts.confirmed;
    const unchanged = (): LinkTarget | null => {
      const now = there();
      const link = now?.link ?? null;
      const sourceKept = link && decided?.link ? sameSource(link, decided.link) : link === (decided?.link ?? null);
      if (now?.id !== decided?.id || !(sourceKept || (link && sameSource(link, source)))) throw new LinkTargetChangedError(`${target} is not what it was; what is there was kept`);
      return now;
    };
    unchanged();
    const fetching = this.fetchOptions(opts);
    const result = await this.host.source.export(source, fetching);
    this.stillWanted(opts.signal, fetching.signal);
    if (!result) throw new Error('the reference manager sent no export');
    this.notBinary(target);
    const now = unchanged()?.link;
    if (now && sameSource(now, source) && isNewer(now.version, result.version)) return report(doc.readText(target));
    const link: FileLink = {
      provider: 'zotero',
      libraryId: source.libraryId,
      libraryName: names.library,
      collectionId: source.collectionId,
      collectionName: source.collectionId === null ? null : (names.collection ?? ''),
      format: source.format,
      version: result.version,
      refreshedAt: this.host.now(),
      refreshedBy: this.host.author(),
    };
    doc.setFileLink(target, link, result.text);
    return report(result.text);
  }

  async refresh(path: string, opts: { signal?: AbortSignal; onProgress?: Progress } = {}): Promise<{ status: 'unchanged' } | { status: 'updated'; entries: number; keys: BibKeyReport }> {
    this.editorsOnly();
    const doc = this.host.document;
    const link = doc.fileLinks().get(path);
    const fileId = doc.fileIds().get(path);
    if (!link || fileId === undefined) throw new NotLinkedError(`${path} is not linked to a reference manager`);
    const source: ReferenceSourceRef = { libraryId: link.libraryId, collectionId: link.collectionId, format: link.format };
    const fetching = this.fetchOptions(opts);
    const result = await this.host.source.export(source, { ...fetching, ifNewerThan: link.version });
    this.stillWanted(opts.signal, fetching.signal);
    if (!result) return { status: 'unchanged' };
    const now = [...doc.fileIds()].find(([, id]) => id === fileId)?.[0];
    const current = now === undefined ? undefined : doc.fileLinks().get(now);
    if (now === undefined || !current || !sameSource(current, link)) {
      throw new NotLinkedError(`${path} was unlinked, removed or linked elsewhere while it was refreshed`);
    }
    if (current.version !== link.version && !isNewer(result.version, current.version)) return { status: 'unchanged' };
    if (doc.readText(now) === result.text) return { status: 'unchanged' };
    doc.setFileLink(now, { ...current, version: result.version, refreshedAt: this.host.now(), refreshedBy: this.host.author() }, result.text);
    return { status: 'updated', ...report(result.text) };
  }

  unlink(path: string): void {
    this.editorsOnly();
    if (this.host.document.fileLinks().has(path)) this.host.document.setFileLink(path, null);
  }

  roleChanged(): void {
    if (this.closed || this.host.role() !== 'viewer') return;
    this.editing.abort(new ReadOnlyProjectError('this person became a viewer during the fetch; it was cancelled'));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.unsubscribe();
    this.lifetime.abort(new Error('project session is closed'));
  }

  private fetchOptions(opts: { signal?: AbortSignal; onProgress?: Progress }): { signal: AbortSignal; onProgress: Progress } {
    if (this.editing.signal.aborted) this.editing = new AbortController();
    const signal = AbortSignal.any([...(opts.signal ? [opts.signal] : []), this.lifetime.signal, this.editing.signal]);
    return {
      signal,
      onProgress: (done, total) => {
        if (!this.closed && !signal.aborted) opts.onProgress?.(done, total);
      },
    };
  }

  private stillWanted(caller: AbortSignal | undefined, fetching: AbortSignal): void {
    if (caller?.aborted) throw caller.reason;
    this.editorsOnly();
    if (fetching.aborted) throw fetching.reason;
  }

  private notBinary(path: string): void {
    if (this.host.document.listFiles().get(path)?.kind === 'binary') throw new Error(`${path} is a binary file: it cannot hold a linked .bib file`);
  }

  private editorsOnly(): void {
    this.host.assertOpen();
    if (this.host.role() === 'viewer') throw new ReadOnlyProjectError('a viewer cannot link, refresh or unlink a reference file');
  }

  private notify(): void {
    if (this.closed) return;
    for (const listener of [...this.listeners]) listener();
  }
}
