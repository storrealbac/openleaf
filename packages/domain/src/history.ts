export type FileChange =
  | { kind: 'added'; path: string; binary: boolean }
  | { kind: 'removed'; path: string; binary: boolean }
  | { kind: 'changed'; path: string; binary: boolean }
  | { kind: 'renamed'; from: string; path: string; binary: boolean; changed: boolean };
export interface FileState { id: string; path: string; binary: boolean; content: string }

const RANK: Record<FileChange['kind'], number> = { removed: 0, added: 1, changed: 2, renamed: 3 };

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
