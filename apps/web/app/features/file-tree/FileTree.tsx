import type { DocEntry, FileLink, ProjectSession } from '@core/application';
import { decodeTextFile, isTextPath, normalizePath } from '@core/domain';
import { useT } from '@lib/i18n';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Label,
  cn,
} from '@lib/ui';
import {
  BookMarked,
  ChevronRight,
  Download,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  ImageIcon,
  File as FileIcon,
  Link2,
  MoreHorizontal,
  Pencil,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode, type RefObject, useEffect } from 'react';
import { toast } from 'sonner';
import { useWorkspaceStore } from '../../state/workspace';
import { buildTree, joinPath, parentOf, pathsUnder, type TreeNode } from './tree';

export interface FileTreeProps {
  session: ProjectSession;
  files: ReadonlyMap<string, DocEntry>;
  mainFile: string;
  /** Open a file in the editor pane (and focus its editor when `focus`). */
  onOpen(path: string, focus: boolean): void;
  /** Called before the document renames, so open editors follow. */
  onBeforeRename(from: string, to: string): void;
  /** Filled with the tree's commands, for the command palette. */
  commandsRef?: RefObject<TreeCommands | null>;
  /** A viewer's tree: files open and binaries download; nothing is created, renamed, removed or uploaded. */
  readOnly?: boolean;
  /** Open comment threads plus pending suggestions per file (files with none are absent): shown beside the file's name. */
  reviewCounts?: ReadonlyMap<string, number>;
  /** Files linked to a reference manager (M4c), by path: marked in the tree. */
  links?: ReadonlyMap<string, FileLink>;
  /** "New file from Zotero", beside the other new-file controls (editors). Absent: not offered. */
  onNewFromZotero?: () => void;
}

export interface TreeCommands {
  upload(): void;
  newFile(): void;
}

type DialogState =
  | { kind: 'new-file'; folder: string }
  | { kind: 'new-folder'; folder: string }
  | { kind: 'rename'; path: string; isFolder: boolean }
  | { kind: 'delete'; path: string; isFolder: boolean }
  | null;

const IMAGE = /\.(png|jpe?g|gif|svg|webp|bmp|pdf|eps)$/i;

/**
 * Uploads files into a folder: text files as text (UTF-8, or windows-1252 as on import), others as binaries. An upload
 * onto a file linked to Zotero unlinks it, so that a later refresh does not replace the uploaded text.
 */
export async function addFiles(session: ProjectSession, folder: string, list: readonly File[]): Promise<number> {
  let added = 0;
  for (const file of list) {
    const path = normalizePath(joinPath(folder, file.name));
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = isTextPath(path) ? decodeTextFile(bytes) : null;
    if (text !== null) {
      if (session.references.links().has(path)) session.references.unlink(path);
      session.document.createText(path, text.text, text.encoding);
    } else await session.addBinary(path, bytes);
    added++;
  }
  return added;
}

/** The project's files: open, create, rename, delete, upload. */
const NO_COUNTS: ReadonlyMap<string, number> = new Map();
const NO_LINKS: ReadonlyMap<string, FileLink> = new Map();

export function FileTree({ session, files, mainFile, onOpen, onBeforeRename, commandsRef, readOnly = false, reviewCounts = NO_COUNTS, links = NO_LINKS, onNewFromZotero }: FileTreeProps) {
  const t = useT('files');
  const emptyFolders = useWorkspaceStore((s) => s.emptyFolders);
  const addEmptyFolder = useWorkspaceStore((s) => s.addEmptyFolder);
  const dropEmptyFolders = useWorkspaceStore((s) => s.dropEmptyFoldersWithin);
  const tree = useMemo(() => buildTree(files, emptyFolders), [files, emptyFolders]);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [replace, setReplace] = useState<{ folder: string; files: File[]; conflicts: string[] } | null>(null);
  const [dragging, setDragging] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadFolder = useRef('');
  const heading = useRef<HTMLHeadingElement>(null);

  const startUpload = (folder: string) => {
    uploadFolder.current = folder;
    uploadInput.current?.click();
  };
  useEffect(() => {
    if (!commandsRef || readOnly) return;
    commandsRef.current = {
      upload() {
        uploadFolder.current = '';
        uploadInput.current?.click();
      },
      newFile: () => setDialog({ kind: 'new-file', folder: '' }),
    };
    return () => {
      commandsRef.current = null;
    };
  }, [commandsRef, readOnly]);

  const upload = async (folder: string, list: File[], confirmed = false) => {
    if (list.length === 0) return;
    const conflicts = list.map((f) => joinPath(folder, f.name)).filter((p) => files.has(p));
    if (!confirmed && conflicts.length > 0) {
      setReplace({ folder, files: list, conflicts });
      return;
    }
    const pending = toast.loading(t('upload.inProgress', { count: list.length }));
    try {
      const added = await addFiles(session, folder, list);
      dropEmptyFolders(list.map((f) => joinPath(folder, f.name)));
      toast.success(t('upload.done', { count: added }), { id: pending });
      const first = list[0];
      if (list.length === 1 && first) onOpen(joinPath(folder, first.name), false);
    } catch {
      toast.error(t('upload.failed', { name: list.map((f) => f.name).join(', ') }), { id: pending });
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (readOnly) return;
    void upload('', [...event.dataTransfer.files]);
  };

  const createFile = (path: string) => {
    session.document.createText(path, '');
    dropEmptyFolders([path]);
    setDialog(null);
    // Shown now; focused once the dialog has closed (PathDialog's onCreated), since
    // a modal dialog keeps the focus inside it until then.
    onOpen(path, false);
  };

  const rename = (from: string, to: string) => {
    onBeforeRename(from, to);
    if (pathsUnder(files, from).length > 0) session.document.rename(from, to);
    useWorkspaceStore.getState().renamed(from, to);
    if (mainFile === from || mainFile.startsWith(`${from}/`)) session.document.setSettings({ mainFile: to + mainFile.slice(from.length) });
    setDialog(null);
  };

  const remove = (path: string) => {
    session.document.remove(path);
    dropEmptyFolders([path]);
    setDialog(null);
    heading.current?.focus();
  };

  return (
    <section
      aria-labelledby="file-tree-heading"
      className={cn('relative flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground', dragging && 'ring-2 ring-ring/60 ring-inset')}
      onDragEnter={(e) => {
        if (!readOnly && e.dataTransfer.types.includes('Files')) setDragging(true);
      }}
      onDragOver={(e) => {
        if (!readOnly && e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b ps-3 pe-1">
        <h2 id="file-tree-heading" ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground outline-none">
          {t('editor:panes.files')}
        </h2>
        {readOnly ? null : (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={t('actions.newFile')} title={t('actions.newFile')} onClick={() => setDialog({ kind: 'new-file', folder: '' })}>
              <FilePlus aria-hidden />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t('actions.newFolder')} title={t('actions.newFolder')} onClick={() => setDialog({ kind: 'new-folder', folder: '' })}>
              <FolderPlus aria-hidden />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t('actions.upload')} title={t('actions.upload')} onClick={() => startUpload('')}>
              <Upload aria-hidden />
            </Button>
            {onNewFromZotero ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('editor:references.newFile.open')}
                title={t('editor:references.newFile.open')}
                data-slot="new-from-zotero"
                onClick={onNewFromZotero}
              >
                <BookMarked aria-hidden />
              </Button>
            ) : null}
          </>
        )}
        <input
          ref={uploadInput}
          type="file"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-testid="upload-files-input"
          onChange={(e) => {
            const list = [...(e.target.files ?? [])];
            e.target.value = '';
            void upload(uploadFolder.current, list);
          }}
        />
      </div>
      <nav aria-label={t('tree.label')} className="min-h-0 flex-1 overflow-auto py-1">
        {tree.length === 0 ? (
          <div className="flex flex-col items-start gap-2 px-3 py-4 text-sm text-muted-foreground">
            <p>{t('tree.empty')}</p>
            {readOnly ? null : (
              <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'new-file', folder: '' })}>
                <FilePlus aria-hidden />
                {t('actions.newFile')}
              </Button>
            )}
          </div>
        ) : (
          <TreeLevel
            nodes={tree}
            depth={0}
            mainFile={mainFile}
            readOnly={readOnly}
            counts={reviewCounts}
            links={links}
            onOpen={onOpen}
            onAction={(action) => {
              if (action.kind === 'upload') startUpload(action.folder);
              else if (action.kind === 'main') session.document.setSettings({ mainFile: action.path });
              else if (action.kind === 'download') download(session, action.path);
              else setDialog(action);
            }}
          />
        )}
      </nav>
      {dragging ? (
        <div aria-hidden className="pointer-events-none absolute inset-x-2 bottom-2 rounded-md border border-dashed bg-background/95 px-3 py-2 text-center text-xs">
          {t('upload.dropTarget')}
        </div>
      ) : null}

      <PathDialog
        state={dialog}
        files={files}
        emptyFolders={emptyFolders}
        onClose={() => setDialog(null)}
        onNewFile={createFile}
        onCreated={(path) => onOpen(path, true)}
        onNewFolder={(path) => {
          addEmptyFolder(path);
          setDialog(null);
        }}
        onRename={rename}
      />
      <AlertDialog open={dialog?.kind === 'delete'} onOpenChange={(open) => (open ? null : setDialog(null))}>
        {dialog?.kind === 'delete' ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('delete.title', { path: dialog.path })}</AlertDialogTitle>
              <AlertDialogDescription>
                {dialog.isFolder ? t('delete.folderBody', { count: pathsUnder(files, dialog.path).length }) : t('delete.fileBody')}
              </AlertDialogDescription>
              {dialog.path === mainFile || mainFile.startsWith(`${dialog.path}/`) ? (
                <p className="text-sm font-medium text-destructive">{t('delete.mainFileWarning')}</p>
              ) : null}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove(dialog.path)}>
                {t('delete.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
      <AlertDialog open={replace !== null} onOpenChange={(open) => (open ? null : setReplace(null))}>
        {replace ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('upload.replaceTitle', { path: replace.conflicts.join(', ') })}</AlertDialogTitle>
              <AlertDialogDescription>{t('upload.replaceBody')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common:actions.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  const pending = replace;
                  setReplace(null);
                  void upload(pending.folder, pending.files, true);
                }}
              >
                {t('upload.replaceConfirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </section>
  );
}

function download(session: ProjectSession, path: string) {
  const bytes = session.readBinary(path);
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  const a = document.createElement('a');
  a.href = url;
  a.download = path.split('/').pop() ?? path;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type TreeAction =
  | Exclude<DialogState, null>
  | { kind: 'upload'; folder: string }
  | { kind: 'main'; path: string }
  | { kind: 'download'; path: string };

function TreeLevel({
  nodes,
  depth,
  mainFile,
  readOnly,
  counts,
  links,
  onOpen,
  onAction,
}: {
  nodes: readonly TreeNode[];
  depth: number;
  mainFile: string;
  readOnly: boolean;
  counts: ReadonlyMap<string, number>;
  links: ReadonlyMap<string, FileLink>;
  onOpen(path: string, focus: boolean): void;
  onAction(action: TreeAction): void;
}) {
  return (
    <ul className="flex flex-col">
      {nodes.map((node) => (
        <li key={node.path}>
          {node.kind === 'folder' ? (
            <FolderRow node={node} depth={depth} mainFile={mainFile} readOnly={readOnly} counts={counts} links={links} onOpen={onOpen} onAction={onAction} />
          ) : (
            <FileRow
              path={node.path}
              name={node.name}
              entry={node.entry}
              depth={depth}
              isMain={node.path === mainFile}
              readOnly={readOnly}
              reviewCount={counts.get(node.path) ?? 0}
              linked={links.has(node.path)}
              onOpen={onOpen}
              onAction={onAction}
            />
          )}
        </li>
      ))}
    </ul>
  );
}

const rowClass =
  'group/row flex h-7 items-center rounded-md pe-0.5 text-sm hover:bg-sidebar-accent has-[button[aria-current=true]]:bg-sidebar-accent has-[button[aria-current=true]]:font-medium';

function FolderRow({
  node,
  depth,
  mainFile,
  readOnly,
  counts,
  links,
  onOpen,
  onAction,
}: {
  node: Extract<TreeNode, { kind: 'folder' }>;
  depth: number;
  mainFile: string;
  readOnly: boolean;
  counts: ReadonlyMap<string, number>;
  links: ReadonlyMap<string, FileLink>;
  onOpen(path: string, focus: boolean): void;
  onAction(action: TreeAction): void;
}) {
  const t = useT('files');
  const collapsed = useWorkspaceStore((s) => s.collapsed.includes(node.path));
  const toggle = useWorkspaceStore((s) => s.toggleFolder);
  return (
    <>
      <div className={cn(rowClass, 'mx-1')} style={{ paddingInlineStart: `${depth * 12}px` }}>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={t('tree.folder', { path: node.path })}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md ps-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
          onClick={() => toggle(node.path)}
        >
          <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', !collapsed && 'rotate-90')} aria-hidden />
          {collapsed ? <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <FolderOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          <span className="truncate">{node.name}</span>
        </button>
        {readOnly ? null : (
        <RowMenu
          label={t('actions.menu', { path: node.path })}
          items={[
            { key: 'new-file', icon: <FilePlus aria-hidden />, label: t('actions.newFile'), run: () => onAction({ kind: 'new-file', folder: node.path }) },
            { key: 'new-folder', icon: <FolderPlus aria-hidden />, label: t('actions.newFolder'), run: () => onAction({ kind: 'new-folder', folder: node.path }) },
            { key: 'upload', icon: <Upload aria-hidden />, label: t('actions.upload'), run: () => onAction({ kind: 'upload', folder: node.path }) },
            'separator',
            { key: 'rename', icon: <Pencil aria-hidden />, label: t('actions.rename'), run: () => onAction({ kind: 'rename', path: node.path, isFolder: true }) },
            { key: 'delete', icon: <Trash2 aria-hidden />, label: t('actions.delete'), destructive: true, run: () => onAction({ kind: 'delete', path: node.path, isFolder: true }) },
          ]}
        />
        )}
      </div>
      {collapsed ? null : node.children.length === 0 ? (
        <p className="mx-1 py-1 text-xs text-muted-foreground italic" style={{ paddingInlineStart: `${(depth + 1) * 12 + 26}px` }}>
          {t('tree.emptyFolder')}
        </p>
      ) : (
        <TreeLevel nodes={node.children} depth={depth + 1} mainFile={mainFile} readOnly={readOnly} counts={counts} links={links} onOpen={onOpen} onAction={onAction} />
      )}
    </>
  );
}

function FileRow({
  path,
  name,
  entry,
  depth,
  isMain,
  readOnly,
  reviewCount,
  linked,
  onOpen,
  onAction,
}: {
  path: string;
  name: string;
  entry: DocEntry;
  depth: number;
  isMain: boolean;
  readOnly: boolean;
  reviewCount: number;
  /** Linked to a reference manager: marked, and read-only in the editor. */
  linked: boolean;
  onOpen(path: string, focus: boolean): void;
  onAction(action: TreeAction): void;
}) {
  const t = useT('files');
  const active = useWorkspaceStore((s) => s.active === path);
  const Icon = entry.kind === 'text' ? FileText : IMAGE.test(path) ? ImageIcon : FileIcon;
  return (
    <div className={cn(rowClass, 'mx-1')} style={{ paddingInlineStart: `${depth * 12}px` }}>
      <button
        type="button"
        aria-current={active}
        title={path}
        className="flex h-full min-w-0 flex-1 items-center rounded-md ps-[26px] text-start outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        onClick={() => onOpen(path, true)}
      >
        <Icon className="me-1.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate">{name}</span>
        {linked ? (
          <span data-slot="linked-mark" title={t('editor:references.tree.linked')} className="ms-1.5 flex shrink-0 items-center text-sky-700 dark:text-sky-400">
            <Link2 className="size-3.5" aria-hidden />
            <span className="sr-only">{t('editor:references.tree.linked')}</span>
          </span>
        ) : null}
        {reviewCount > 0 ? (
          <span
            data-slot="review-count"
            data-count={reviewCount}
            title={t('editor:review.count', { count: reviewCount })}
            className="ms-1.5 flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-500/20 px-1 text-[10px] leading-none font-semibold text-foreground tabular-nums"
          >
            <span aria-hidden>{reviewCount}</span>
            <span className="sr-only">{t('editor:review.count', { count: reviewCount })}</span>
          </span>
        ) : null}
        {/* The badge takes only the room the name leaves (no width of its own), so the name wins.
            Without room for the whole star, the star wraps onto a second line, which is clipped. */}
        {isMain ? (
          <span className="flex h-4 min-w-0 grow basis-0 flex-wrap justify-end overflow-hidden text-muted-foreground" title={t('tree.mainFileBadge')}>
            <span className="h-4 w-0" aria-hidden />
            <span className="flex h-4 items-center ps-1.5 pe-1" aria-hidden>
              <Star className="size-3 fill-current" />
            </span>
            <span className="sr-only">{t('tree.mainFileBadge')}</span>
          </span>
        ) : null}
      </button>
      {readOnly && entry.kind !== 'binary' ? null : (
        <RowMenu
          label={t('actions.menu', { path })}
          items={
            readOnly
              ? [{ key: 'download', icon: <Download aria-hidden />, label: t('actions.download'), run: () => onAction({ kind: 'download', path }) }]
              : [
                  ...(entry.kind === 'text' && /\.tex$/i.test(path) && !isMain
                    ? [{ key: 'main', icon: <Star aria-hidden />, label: t('actions.setMainFile'), run: () => onAction({ kind: 'main', path }) }]
                    : []),
                  ...(entry.kind === 'binary' ? [{ key: 'download', icon: <Download aria-hidden />, label: t('actions.download'), run: () => onAction({ kind: 'download', path }) }] : []),
                  { key: 'rename', icon: <Pencil aria-hidden />, label: t('actions.rename'), run: () => onAction({ kind: 'rename', path, isFolder: false }) },
                  { key: 'delete', icon: <Trash2 aria-hidden />, label: t('actions.delete'), destructive: true, run: () => onAction({ kind: 'delete', path, isFolder: false }) },
                ]
          }
        />
      )}
    </div>
  );
}

type MenuItem = { key: string; icon: ReactNode; label: string; run(): void; destructive?: boolean } | 'separator';

function RowMenu({ label, items }: { label: string; items: readonly MenuItem[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            title={label}
            // Takes no room until the row is hovered or the button focused or open, so names keep the width.
            className="h-6 w-0 min-w-0 overflow-hidden opacity-0 group-hover/row:ms-1 group-hover/row:w-6 group-hover/row:opacity-100 focus-visible:ms-1 focus-visible:w-6 focus-visible:opacity-100 aria-expanded:ms-1 aria-expanded:w-6 aria-expanded:opacity-100"
          />
        }
      >
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {items.map((item, i) =>
          item === 'separator' ? (
            <DropdownMenuSeparator key={`sep-${i}`} />
          ) : (
            <DropdownMenuItem key={item.key} variant={item.destructive ? 'destructive' : 'default'} onClick={item.run}>
              {item.icon}
              {item.label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PathDialog({
  state,
  files,
  emptyFolders,
  onClose,
  onNewFile,
  onCreated,
  onNewFolder,
  onRename,
}: {
  state: DialogState;
  files: ReadonlyMap<string, DocEntry>;
  emptyFolders: readonly string[];
  onClose(): void;
  onNewFile(path: string): void;
  /** After the dialog that created a file has closed. */
  onCreated(path: string): void;
  onNewFolder(path: string): void;
  onRename(from: string, to: string): void;
}) {
  const t = useT('files');
  const open = state !== null && state.kind !== 'delete';
  /** The file this dialog just created, to focus once it has closed. */
  const created = useRef<string | null>(null);
  const exists = (path: string) =>
    files.has(path) || pathsUnder(files, path).length > 0 || emptyFolders.includes(path);
  let title = '';
  let label = '';
  let submit = '';
  let initial = '';
  let placeholder: string | undefined;
  if (state?.kind === 'new-file') {
    title = t('newFile.title');
    label = t('newFile.nameLabel');
    submit = t('newFile.submit');
    initial = state.folder ? `${state.folder}/` : '';
    placeholder = t('newFile.namePlaceholder');
  } else if (state?.kind === 'new-folder') {
    title = t('newFolder.title');
    label = t('newFolder.nameLabel');
    submit = t('newFolder.submit');
    initial = state.folder ? `${state.folder}/` : '';
  } else if (state?.kind === 'rename') {
    title = t('rename.title', { path: state.path });
    label = t('rename.nameLabel');
    submit = t('rename.submit');
    initial = state.path;
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? null : onClose())}
      onOpenChangeComplete={(o) => {
        const path = created.current;
        created.current = null;
        if (!o && path !== null) onCreated(path);
      }}
    >
      {/* A created file's editor takes the focus: do not hand it back to the button that opened the dialog. */}
      <DialogContent closeLabel={t('common:actions.close')} finalFocus={() => created.current === null}>
        <DialogHeader>
          <DialogTitle className="break-all">{title}</DialogTitle>
        </DialogHeader>
        {open && state ? (
          <PathForm
            key={`${state.kind}-${'path' in state ? state.path : state.folder}`}
            label={label}
            initial={initial}
            placeholder={placeholder}
            submit={submit}
            onCancel={onClose}
            validate={(path) => {
              if (state.kind === 'rename' && path === state.path) return null;
              return exists(path) ? t('validation.exists', { path }) : null;
            }}
            onSubmit={(path) => {
              if (state.kind === 'new-file') {
                created.current = path;
                onNewFile(path);
              } else if (state.kind === 'new-folder') onNewFolder(path);
              else if (state.kind === 'rename') {
                if (path === state.path) onClose();
                else onRename(state.path, path);
              }
            }}
            selectBaseName={state.kind === 'rename' ? parentOf(state.path).length : null}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PathForm({
  label,
  initial,
  placeholder,
  submit,
  validate,
  onSubmit,
  onCancel,
  selectBaseName,
}: {
  label: string;
  initial: string;
  placeholder?: string | undefined;
  submit: string;
  validate(path: string): string | null;
  onSubmit(path: string): void;
  onCancel(): void;
  /** Select the name after this many characters of folder prefix (null: caret at the end). */
  selectBaseName: number | null;
}) {
  const t = useT('files');
  const id = useId();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const submitForm = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) {
      setError(t('validation.empty'));
      return;
    }
    let path: string;
    try {
      path = normalizePath(value.trim());
    } catch {
      setError(t('validation.invalid'));
      return;
    }
    const problem = validate(path);
    if (problem) {
      setError(problem);
      return;
    }
    onSubmit(path);
  };
  return (
    <form onSubmit={submitForm} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          value={value}
          placeholder={placeholder}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          className="font-mono"
          onFocus={(e) => {
            const input = e.currentTarget;
            if (selectBaseName === null) {
              input.setSelectionRange(input.value.length, input.value.length);
              return;
            }
            const start = selectBaseName > 0 ? selectBaseName + 1 : 0;
            const dot = input.value.lastIndexOf('.');
            input.setSelectionRange(start, dot > start ? dot : input.value.length);
          }}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        {error ? (
          <p id={`${id}-error`} className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>
          {t('common:actions.cancel')}
        </Button>
        <Button type="submit">{submit}</Button>
      </DialogFooter>
    </form>
  );
}
