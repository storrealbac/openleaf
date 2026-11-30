import type { Ports, ProjectFileContent } from '../index';

/*
 * The project file, format 1 (see the M2 plan, "Contracts"). A zip holding every
 * current file at its own path, `.project/manifest.json`, `.project/document.bin`
 * (the authority) and `.project/blobs/<sha256>` for binaries only a labelled
 * version still uses.
 *
 * Task 1 stub: Task 2 implements encodeProjectFile and decodeProjectFile.
 */

/** The zip is not one of our project files (no `.project/document.bin`, or it does not decode). */
export class NotAProjectFileError extends Error {}
/** The manifest's `format` is above the one this code reads. */
export class NewerFormatError extends Error {}

export function encodeProjectFile(
  _ports: Pick<Ports, 'archive' | 'documents'>,
  _content: ProjectFileContent,
  _savedAt: number,
): Promise<Uint8Array> {
  return Promise.reject(new Error('encodeProjectFile: not implemented (M2 Task 2)'));
}

export function decodeProjectFile(
  _ports: Pick<Ports, 'archive' | 'documents'>,
  _bytes: Uint8Array,
): Promise<ProjectFileContent> {
  return Promise.reject(new Error('decodeProjectFile: not implemented (M2 Task 2)'));
}
