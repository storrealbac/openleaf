/** Thrown by normalizePath for empty, absolute or parent-escaping paths. */
export class InvalidPathError extends Error {
  override name = 'InvalidPathError';
}

/** Project-relative, forward slashes, no `.` segments. Throws InvalidPathError. */
export function normalizePath(raw: string): string {
  void raw;
  throw new Error('not implemented');
}

export function isTextPath(path: string): boolean {
  void path;
  throw new Error('not implemented');
}
