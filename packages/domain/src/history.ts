// What changed between two states of a project's files (M4a, project history).

export type FileChange =
  | { kind: 'added'; path: string; binary: boolean }
  | { kind: 'removed'; path: string; binary: boolean }
  | { kind: 'changed'; path: string; binary: boolean }
  | { kind: 'renamed'; from: string; path: string; binary: boolean; changed: boolean };
export interface FileState { id: string; path: string; binary: boolean; content: string }   // content: the text, or the hash of a binary

/** At one path, a removal sorts before an addition (a file replaced by another at the same path). */
const RANK: Record<FileChange['kind'], number> = { removed: 0, added: 1, changed: 2, renamed: 3 };

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * What turns `before` into `after`, sorted by path. Files are matched by id.
 *
 * A file whose id is on both sides at another path is `renamed` (with
 * `changed` when its content or kind differs too), never a removal and an
 * addition. Two different ids at one path are a removal and an addition, even
 * when they hold the same content. `binary` is the kind on the side the file
 * is on (the `after` side for a file on both). Paths sort by UTF-16 code unit,
 * the same order on every device; at one path a removal comes first.
 */
export function fileChanges(before: readonly FileState[], after: readonly FileState[]): FileChange[] {
  const old = new Map(before.map((f) => [f.id, f]));
  const out: FileChange[] = [];
  const seen = new Set<string>();
  for (const now of after) {
    seen.add(now.id);
    const was = old.get(now.id);
    if (!was) {
      out.push({ kind: 'added', path: now.path, binary: now.binary });
      continue;
    }
    const changed = was.binary !== now.binary || was.content !== now.content;
    if (was.path !== now.path) out.push({ kind: 'renamed', from: was.path, path: now.path, binary: now.binary, changed });
    else if (changed) out.push({ kind: 'changed', path: now.path, binary: now.binary });
  }
  for (const was of before) if (!seen.has(was.id)) out.push({ kind: 'removed', path: was.path, binary: was.binary });
  return out.sort((a, b) => byCodeUnit(a.path, b.path) || RANK[a.kind] - RANK[b.kind] || byCodeUnit(a.kind === 'renamed' ? a.from : '', b.kind === 'renamed' ? b.from : ''));
}
