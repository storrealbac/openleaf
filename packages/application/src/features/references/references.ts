/*
 * Linked reference files (M4c): ProjectSession.references, on top of the
 * document's file links and the device's ReferenceSourcePort.
 *
 * Reading (links, entries) is open to everyone. link, refresh and unlink are
 * for editors: a viewer gets ReadOnlyProjectError before anything is fetched.
 *
 * A fetch writes once. link and refresh first wait for the whole export, then
 * put the text into the file and set or update its link with one
 * setFileLink(path, link, text): one change of the document, so one update
 * for collaborators, one save, one upload. Before writing they check again
 * that the session is open, the caller did not cancel, the role is still
 * editor, and (refresh) the file still has the link it had (found by file id,
 * so a rename during the fetch is followed); else nothing is written. Losing the
 * right to edit, at any moment of the fetch, aborts it, and it writes nothing
 * even when the right is back before it ends (roleChanged). A link
 * writes only onto what the caller decided on: a path that was free must still
 * be free, and a file that was there must still be that file, with the source it
 * had (or the one being fetched). A collaborator may create or rename a file onto
 * the path during the fetch, take the file away, unlink it or link it elsewhere:
 * LinkTargetChangedError, and what is there is kept. The same, before anything is
 * fetched, when it happened since the caller asked the person (`confirmed`). Neither puts back an older
 * library version. When someone else wrote the file during a refresh's fetch (a
 * refresh on another device, a link to the same source), its export is written
 * only if its version is newer than theirs; a link whose file is at a newer
 * version of the very source it fetched ends as done and writes nothing. A
 * cancelled or failed fetch changes nothing, and the port's errors are passed on
 * as they are. A refresh the service answers "nothing changed", whose text is the
 * file's text, or that a newer write overtook, touches nothing, not even
 * refreshedAt.
 *
 * The key. The session never sees it: it calls the device's port, which holds
 * this person's key (or none: ReferenceAuthError from the port). So a
 * collaborator refreshes with their own key and their own access.
 *
 * entries() parses every `.bib` file once and keeps each file's entries until
 * the document's onChange names that file; typing in another file reads
 * nothing again and returns the same array. onChange fires for a link that
 * changed and for a `.bib` file that changed, here, from a collaborator or a
 * merge. close() aborts a fetch in flight and drops every listener.
 */
import { checkBibKeys, normalizePath, parseBibEntries, type BibEntry, type BibKeyReport } from '@core/domain';
import type { LinkTarget, ProjectReferences } from './api';
import type { ProjectRole } from '../../shared/roles';
import type { FileLink, ProjectDocument } from '../../shared/ports/project-document';
import type { ReferenceSourcePort, ReferenceSourceRef } from './reference-source-port';
import { ReadOnlyProjectError } from '../../shared/errors';

/** refresh() of a file that has no link, or lost it (unlinked, removed, linked elsewhere) while the export was on its way. */
export class NotLinkedError extends Error {}

/**
 * link() whose target is not what it was when the caller confirmed it, or else when link() was called: a file took the
 * free path (created, or renamed onto it), or the file to replace was removed, renamed away, replaced, unlinked, or
 * linked to another source than the one link() fetches.
 */
export class LinkTargetChangedError extends Error {}

/** Zotero's library versions are whole numbers; a version that is not one is never newer. */
const isNewer = (version: string, than: string): boolean => /^\d+$/.test(version) && /^\d+$/.test(than) && Number(version) > Number(than);

/** What the references need from the session that owns them. */
export interface ReferencesHost {
  readonly document: ProjectDocument;
  readonly source: ReferenceSourcePort;
  role(): ProjectRole;
  /** The author this session writes under (ProjectReview.author). */
  author(): string;
  now(): number;
  /** Throws when the session is closed. */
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
  /** Each `.bib` file's entries, by path, until it changes. */
  private readonly parsed = new Map<string, readonly Entry[]>();
  private all: readonly Entry[] | null = null;
  private lastLinks: string;
  private closed = false;
  /** Aborted by close(): every fetch in flight stops. */
  private readonly lifetime = new AbortController();
  /** Aborted when this person stops being an editor, and made anew for the first fetch after they are one again. */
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
    // What the caller decided on: a free path (null), or a file with the source it had. Without `confirmed`, what is there now.
    const decided = opts.confirmed === undefined ? there() : opts.confirmed;
    /** What is there, when it still is that (or is linked to the very source that is wanted). */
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
    // A collaborator brought this source to a newer library version during the fetch: theirs stays, and there is nothing left to do.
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
    // The file, wherever it is now, with the link it had.
    const now = [...doc.fileIds()].find(([, id]) => id === fileId)?.[0];
    const current = now === undefined ? undefined : doc.fileLinks().get(now);
    if (now === undefined || !current || !sameSource(current, link)) {
      throw new NotLinkedError(`${path} was unlinked, removed or linked elsewhere while it was refreshed`);
    }
    // Written by someone else during the fetch: only a newer library version replaces it.
    if (current.version !== link.version && !isNewer(result.version, current.version)) return { status: 'unchanged' };
    if (doc.readText(now) === result.text) return { status: 'unchanged' };
    doc.setFileLink(now, { ...current, version: result.version, refreshedAt: this.host.now(), refreshedBy: this.host.author() }, result.text);
    return { status: 'updated', ...report(result.text) };
  }

  unlink(path: string): void {
    this.editorsOnly();
    if (this.host.document.fileLinks().has(path)) this.host.document.setFileLink(path, null);
  }

  /** The session calls it when it may have learnt another role: a viewer's fetches stop for good, even if the right to edit comes back. */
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
    // Only an editor gets here.
    if (this.editing.signal.aborted) this.editing = new AbortController();
    const signal = AbortSignal.any([...(opts.signal ? [opts.signal] : []), this.lifetime.signal, this.editing.signal]);
    return {
      signal,
      onProgress: (done, total) => {
        if (!this.closed && !signal.aborted) opts.onProgress?.(done, total);
      },
    };
  }

  /** After a fetch: the caller did not cancel, the session is open, and this person may edit and could all along (`fetching`, its signal). */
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
