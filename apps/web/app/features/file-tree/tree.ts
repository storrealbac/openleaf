import type { DocEntry } from '@core/application';

export interface FileNode {
  kind: 'file';
  path: string;
  name: string;
  entry: DocEntry;
}
export interface FolderNode {
  kind: 'folder';
  path: string;
  name: string;
  children: TreeNode[];
}
export type TreeNode = FileNode | FolderNode;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sort(nodes: TreeNode[]): TreeNode[] {
  nodes.sort((a, b) => (a.kind === b.kind ? collator.compare(a.name, b.name) : a.kind === 'folder' ? -1 : 1));
  for (const node of nodes) if (node.kind === 'folder') sort(node.children);
  return nodes;
}

/** Nested folders and files from the document's flat path list, folders first. */
export function buildTree(files: ReadonlyMap<string, DocEntry>, emptyFolders: readonly string[] = []): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, FolderNode>();
  const folder = (path: string): TreeNode[] => {
    if (path === '') return root;
    const existing = folders.get(path);
    if (existing) return existing.children;
    const slash = path.lastIndexOf('/');
    const parent = folder(slash < 0 ? '' : path.slice(0, slash));
    const node: FolderNode = { kind: 'folder', path, name: path.slice(slash + 1), children: [] };
    folders.set(path, node);
    parent.push(node);
    return node.children;
  };
  for (const path of emptyFolders) folder(path);
  for (const [path, entry] of files) {
    const slash = path.lastIndexOf('/');
    folder(slash < 0 ? '' : path.slice(0, slash)).push({ kind: 'file', path, name: path.slice(slash + 1), entry });
  }
  return sort(root);
}

/** Paths of the files inside a folder (or the file itself). */
export function pathsUnder(files: ReadonlyMap<string, DocEntry>, path: string): string[] {
  return [...files.keys()].filter((p) => p === path || p.startsWith(`${path}/`));
}

export function parentOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

export function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}
