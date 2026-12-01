// What the references slice shows the rest of the application: the session's linked `.bib` files.
// @core/application re-exports it from src/index.ts.
import type { BibEntry, BibKeyReport } from '@core/domain';
import type { FileLink } from '../../shared/ports/project-document';
import type { ReferenceSourceRef } from './reference-source-port';

/** What is at a path that link() may write: the file's id (ProjectDocument.fileIds) and its link, as listed. */
export interface LinkTarget { id: string; link: FileLink | null }

/**
 * Linked reference files (M4c): a `.bib` file fetched from the user's
 * reference manager, with its link (FileLink) in the document. See
 * references.ts.
 *
 * A fetch writes once: the file's text and its link change together, in one
 * change of the document, only once the whole export has arrived. A cancelled
 * or failed fetch changes nothing. Losing the right to edit during a fetch
 * cancels it (ReadOnlyProjectError), also when the right comes back before it
 * ends. The errors of the port (ReferenceAuthError,
 * ReferenceNetworkError, ReferenceNotFoundError, ReferenceBusyError, the
 * signal's reason) are passed on unchanged. The key is this device's
 * (App.references): it never enters the session, the document or an error.
 */
export interface ProjectReferences {
  links(): ReadonlyMap<string, FileLink>;
  /** A link changed (here, by a collaborator, by a merge from Drive), or a `.bib` file did (entries() reads anew). */
  onChange(listener: () => void): () => void;
  /**
   * Editors only (else ReadOnlyProjectError, and nothing is fetched). Fetches the source and writes it to `path`, a
   * `.bib` path: a new file, or replacing the text of the text file there after the caller confirmed (a binary file
   * there is refused before fetching). A file that takes `path` during the fetch (created there, or renamed onto it)
   * is kept and nothing is written: LinkTargetChangedError. The same when the file to replace was, during the fetch,
   * removed, renamed away, unlinked, or linked to a source that is neither the one it had nor this one. A file that
   * someone else brought to a newer version of this very source during the fetch is left as it is, and the call ends as
   * done. `entries`: what the BibTeX reader finds in the file's text. `confirmed`: what was at `path` when the person was
   * asked (null: nothing was); when something else is by now, in the same ways, the same error, and nothing is fetched.
   * Without it, what is there when link() is called.
   */
  link(path: string, source: ReferenceSourceRef, names: { library: string; collection: string | null }, opts?: { signal?: AbortSignal; onProgress?(done: number, total: number | null): void; confirmed?: LinkTarget | null }): Promise<{ entries: number; keys: BibKeyReport }>;
  /**
   * Editors only, with this device's own key (none: the port's ReferenceAuthError). 'unchanged' when the service says
   * nothing changed since the link's version, the text it sends is the file's text, or someone else wrote the file
   * during the fetch at the same or a newer library version: then nothing is touched. A file not linked, or unlinked,
   * removed or linked elsewhere during the fetch: NotLinkedError, nothing written.
   */
  refresh(path: string, opts?: { signal?: AbortSignal; onProgress?(done: number, total: number | null): void }): Promise<{ status: 'unchanged' } | { status: 'updated'; entries: number; keys: BibKeyReport }>;
  /** Editors only. The file stays, as an ordinary file; a file with no link is left alone. */
  unlink(path: string): void;
  /** Every entry of every `.bib` file of the project (linked or not), by path then line: read once and kept until one of those files changes. */
  entries(): readonly (BibEntry & { path: string })[];
}
