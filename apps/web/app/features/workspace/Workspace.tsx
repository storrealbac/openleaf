import type { ProjectSession } from '@core/application';
import type { Diagnostic, EngineKind } from '@core/domain';
import { chooseLanguage, languageNames, supportedLanguages, useT } from '@lib/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@lib/ui';
import { ArrowLeft, CloudUpload, Command, Download, Languages, MoreHorizontal, Package, Play, SunMoon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePanelRef } from 'react-resizable-panels';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { useThemeStore, type ThemeChoice } from '../../state/theme';
import { useWorkspaceStore } from '../../state/workspace';
import { CompileLog } from '../compile-log/CompileLog';
import { signInFromClick, useSyncOnFocus, useSyncState } from '../drive/hooks';
import { FileTree, type TreeCommands } from '../file-tree/FileTree';
import { CommandPalette } from './CommandPalette';
import { CompileStatus } from './CompileStatus';
import { EditorPane, EditorRegistry } from './EditorPane';
import { useCompileState, useCompileStats, useFiles, useSettings } from './hooks';
import { PdfPane, pdfOf } from './PdfPane';
import { SaveIndicator } from './SaveIndicator';
import { SyncBanner } from './SyncBanner';

const ENGINES: readonly EngineKind[] = ['pdflatex', 'xelatex', 'lualatex'];
const PALETTE_SHORTCUT = 'Ctrl K';

function saveBytes(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A safe file name for downloads, from the project name. */
export function fileBaseName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'project';
}

/** `/p/:id`: file tree, editor and log, PDF. */
export function Workspace({ session }: { session: ProjectSession }) {
  const t = useT('editor');
  const { monitor, app, drive } = useServices();
  const navigate = useNavigate();
  const files = useFiles(session.document);
  const settings = useSettings(session.document);
  // The tab title follows the project name, also when it is renamed here.
  const appName = t('common:appName');
  useEffect(() => {
    document.title = `${settings.name} · ${appName}`;
  }, [settings.name, appName]);
  const state = useCompileState(session);
  const stats = useCompileStats(session, monitor);
  const registry = useMemo(() => new EditorRegistry(session), [session]);
  const [autoCompile, setAutoCompileState] = useState(true);
  const openFiles = useWorkspaceStore((s) => s.openFiles);
  const active = useWorkspaceStore((s) => s.active);
  const logOpen = useWorkspaceStore((s) => s.logOpen);
  const logTab = useWorkspaceStore((s) => s.logTab);
  const paletteOpen = useWorkspaceStore((s) => s.paletteOpen);
  const store = useWorkspaceStore.getState;
  const logPanel = usePanelRef();
  const treeCommands = useRef<TreeCommands | null>(null);

  // Open the main file when the project opens.
  useEffect(() => {
    const main = session.document.getSettings().mainFile;
    const list = session.document.listFiles();
    const first = list.get(main)?.kind === 'text' ? main : ([...list].find(([, e]) => e.kind === 'text')?.[0] ?? null);
    store().reset(first);
  }, [session, store]);

  // Close the editor of a file that no longer exists (it would stay detached).
  useEffect(() => {
    const gone = new Set(openFiles.filter((p) => files.get(p)?.kind !== 'text'));
    if (active !== null && !files.has(active) && !openFiles.includes(active)) gone.add(active);
    if (gone.size === 0) return;
    registry.drop(gone);
    store().removed(gone);
  }, [files, openFiles, active, registry, store]);

  // The diagnostics of the last finished compile stay shown while the next one runs.
  const [lastDone, setLastDone] = useState<{ diagnostics: readonly Diagnostic[]; log: string } | null>(() => {
    const s = session.getCompileState();
    return s.status === 'done' ? { diagnostics: s.diagnostics, log: s.log } : null;
  });
  useEffect(
    () =>
      session.onCompileState((s) => {
        if (s.status === 'done') setLastDone({ diagnostics: s.diagnostics, log: s.log });
      }),
    [session],
  );

  const pdf = pdfOf(state);

  const setLogOpen = (open: boolean, tab?: 'diagnostics' | 'raw') => {
    store().setLog(open, tab);
    const panel = logPanel.current;
    if (!panel) return;
    if (open && panel.isCollapsed()) panel.expand();
    if (!open && !panel.isCollapsed()) panel.collapse();
  };

  const openFile = useCallback(
    (path: string, focus: boolean) => {
      const entry = session.document.listFiles().get(path);
      if (!entry) return;
      store().open(path, entry.kind === 'text');
      if (focus && entry.kind === 'text') {
        // The editor mounts on a later render when the file was not open yet.
        const focusWhenReady = (tries: number) => {
          const api = registry.api(path);
          if (api) api.focus();
          else if (tries > 0) requestAnimationFrame(() => focusWhenReady(tries - 1));
        };
        requestAnimationFrame(() => focusWhenReady(10));
      }
    },
    [session, store, registry],
  );

  const jump = useCallback(
    (d: Diagnostic) => {
      if (d.file === null) return;
      openFile(d.file, false);
      const reveal = (tries: number) => {
        const api = registry.api(d.file ?? '');
        if (api) {
          api.revealLine(d.line ?? 1);
          api.focus();
        } else if (tries > 0) requestAnimationFrame(() => reveal(tries - 1));
      };
      requestAnimationFrame(() => reveal(10));
    },
    [openFile, registry],
  );

  const setAutoCompile = useCallback(
    (on: boolean) => {
      session.setAutoCompile(on);
      setAutoCompileState(on);
      if (on) session.compileNow();
    },
    [session],
  );

  const recompile = useCallback(() => session.compileNow(), [session]);
  const downloadPdf = useCallback(() => {
    if (pdf) saveBytes(pdf, `${fileBaseName(settings.name)}.pdf`, 'application/pdf');
  }, [pdf, settings.name]);
  const exportZip = useCallback(async () => {
    const pending = toast.loading(t('exporting'));
    try {
      const zip = await session.exportZip();
      saveBytes(zip, `${fileBaseName(settings.name)}.zip`, 'application/zip');
      toast.dismiss(pending);
    } catch {
      toast.error(t('common:errors.unexpected'), { id: pending });
    }
  }, [session, settings.name, t]);

  // Keyboard: Ctrl/Cmd+S or Ctrl/Cmd+Enter recompiles; Ctrl/Cmd+K or Ctrl/Cmd+Shift+P opens the palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      if (key === 's' || key === 'enter') {
        e.preventDefault();
        session.compileNow();
      } else if (key === 'k' || (key === 'p' && e.shiftKey)) {
        e.preventDefault();
        store().setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session, store]);

  // Drive: check for other devices' changes when the tab comes back.
  useSyncOnFocus(session, drive !== null);
  const sync = useSyncState(session);
  const saveToDrive = useCallback(() => {
    // Straight from the click when a sign-in is needed: the window may open only inside the gesture.
    const signedIn = app.auth.token() !== null ? Promise.resolve(true) : signInFromClick(app.auth);
    const pending = toast.loading(t('drive.saving'));
    signedIn
      .then(async (ok) => {
        if (!ok) {
          toast.dismiss(pending);
          return;
        }
        await session.linkToRemote();
        toast.success(t('drive.saved'), { id: pending });
      })
      .catch(() => toast.error(t('drive.saveFailed'), { id: pending }));
  }, [app, session, t]);

  const texFiles = useMemo(() => [...files].filter(([p, e]) => e.kind === 'text' && /\.tex$/i.test(p)).map(([p]) => p).sort(), [files]);

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      <header aria-label={t('topBar.label')} className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" nativeButton={false} aria-label={t('backToProjects')} render={<Link to="/projects" />} />}>
            <ArrowLeft aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{t('backToProjects')}</TooltipContent>
        </Tooltip>
        <ProjectName session={session} name={settings.name} />
        <SaveIndicator session={session} />
        <div className="ms-auto flex min-w-0 items-center gap-1">
          <CompileStatus state={state} stats={stats} onClick={() => setLogOpen(true, 'diagnostics')} />
          <Select
            items={ENGINES.map((e) => ({ value: e, label: t(`common:engines.${e}`) }))}
            value={settings.engine}
            onValueChange={(value) => {
              if (value === 'pdflatex' || value === 'xelatex' || value === 'lualatex') session.document.setSettings({ engine: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={t('engine.label')} title={t('engine.hint')} className="w-28 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENGINES.map((e) => (
                <SelectItem key={e} value={e}>
                  {t(`common:engines.${e}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            items={texFiles.map((p) => ({ value: p, label: p }))}
            value={texFiles.includes(settings.mainFile) ? settings.mainFile : null}
            onValueChange={(value) => {
              if (typeof value === 'string') session.document.setSettings({ mainFile: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={t('mainFile.label')} title={t('mainFile.hint')} className="max-w-40 min-w-24 font-mono text-xs">
              <SelectValue placeholder={t('mainFile.none')} />
            </SelectTrigger>
            <SelectContent>
              {texFiles.map((p) => (
                <SelectItem key={p} value={p} className="font-mono text-xs">
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:text-foreground" title={t('autoCompile.hint')}>
            <Switch size="sm" checked={autoCompile} onCheckedChange={(on: boolean) => setAutoCompile(on)} aria-label={t('autoCompile.label')} />
            <span className="hidden xl:inline">{t('autoCompile.label')}</span>
          </label>
          <Button size="sm" onClick={recompile} title={t('recompile')} disabled={state.status === 'loading-engine'}>
            <Play aria-hidden />
            {/* Icon only below 1,280 px, where the German labels would push the bar's end out of view. */}
            <span className="sr-only xl:not-sr-only">{t('recompile')}</span>
          </Button>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t('downloadPdf')} disabled={!pdf} onClick={downloadPdf} />}>
              <Download aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{t('downloadPdf')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t('exportZip')} onClick={() => void exportZip()} />}>
              <Package aria-hidden />
            </TooltipTrigger>
            <TooltipContent>{t('exportZip')}</TooltipContent>
          </Tooltip>
          <MoreMenu onPalette={() => store().setPalette(true)} onSaveToDrive={drive && sync.status === 'local-only' ? saveToDrive : null} />
        </div>
      </header>
      <SyncBanner session={session} />

      <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel id="files" defaultSize="17%" minSize="10%" maxSize="35%" collapsible collapsedSize="0%">
          <FileTree
            session={session}
            files={files}
            mainFile={settings.mainFile}
            onOpen={openFile}
            onBeforeRename={(from, to) => registry.renamed(from, to)}
            commandsRef={treeCommands}
          />
        </ResizablePanel>
        <ResizableHandle aria-label={t('panes.resize')} />
        <ResizablePanel id="source" defaultSize="41%" minSize="20%">
          <ResizablePanelGroup orientation="vertical">
            <ResizablePanel id="editor" minSize="20%">
              <EditorPane session={session} registry={registry} files={files} diagnostics={lastDone?.diagnostics ?? []} />
            </ResizablePanel>
            <ResizableHandle aria-label={t('panes.resize')} />
            <ResizablePanel
              id="log"
              panelRef={logPanel}
              defaultSize={36}
              minSize="15%"
              collapsible
              collapsedSize={36}
              onResize={() => {
                const collapsed = logPanel.current?.isCollapsed() ?? true;
                if (collapsed === store().logOpen) store().setLog(!collapsed);
              }}
            >
              <CompileLog
                diagnostics={lastDone?.diagnostics ?? null}
                log={lastDone?.log ?? null}
                open={logOpen}
                tab={logTab}
                onOpenChange={(open) => setLogOpen(open)}
                onTabChange={(tab) => store().setLog(true, tab)}
                onJump={jump}
              />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
        <ResizableHandle aria-label={t('panes.resize')} />
        <ResizablePanel id="pdf" defaultSize="42%" minSize="20%">
          <PdfPane state={state} pdf={pdf} onRetry={recompile} onShowLog={() => setLogOpen(true, 'diagnostics')} />
        </ResizablePanel>
      </ResizablePanelGroup>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={(open) => store().setPalette(open)}
        files={files}
        autoCompile={autoCompile}
        engine={settings.engine}
        hasPdf={pdf !== null}
        actions={{
          recompile,
          setAutoCompile,
          downloadPdf,
          exportZip: () => void exportZip(),
          newFile: () => treeCommands.current?.newFile(),
          uploadFiles: () => treeCommands.current?.upload(),
          showLog: () => setLogOpen(true),
          setEngine: (engine) => session.document.setSettings({ engine }),
          openFile: (path) => openFile(path, true),
          back: () => void navigate('/projects'),
        }}
      />
    </div>
  );
}

function ProjectName({ session, name }: { session: ProjectSession; name: string }) {
  const t = useT('editor');
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const button = useRef<HTMLButtonElement>(null);
  const finish = (save: boolean) => {
    const trimmed = value.trim();
    if (save && trimmed && trimmed !== name) {
      session.document.setSettings({ name: trimmed });
      // Save now rather than after the autosave delay: a rename is one deliberate act,
      // and a reload right after it must not lose it (see the report on pagehide).
      session.flush().catch(() => {});
    }
    setEditing(false);
    requestAnimationFrame(() => button.current?.focus());
  };
  if (editing) {
    return (
      <input
        autoFocus
        aria-label={t('topBar.projectName')}
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') finish(true);
          if (e.key === 'Escape') finish(false);
        }}
        className="h-7 w-56 rounded-md border border-input bg-transparent px-2 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      />
    );
  }
  return (
    <button
      ref={button}
      type="button"
      title={t('topBar.renameProject')}
      onClick={() => {
        setValue(name);
        setEditing(true);
      }}
      className="h-7 max-w-64 min-w-0 truncate rounded-md px-2 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <h1 className="truncate">{name}</h1>
    </button>
  );
}

function MoreMenu({ onPalette, onSaveToDrive }: { onPalette(): void; onSaveToDrive: (() => void) | null }) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const choice = useThemeStore((s) => s.choice);
  const setChoice = useThemeStore((s) => s.setChoice);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={t('common:actions.more')} title={t('common:actions.more')} />}>
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuItem onClick={onPalette}>
          <Command aria-hidden />
          {t('palette.open')}
          <kbd className="ms-auto text-xs text-muted-foreground">{PALETTE_SHORTCUT}</kbd>
        </DropdownMenuItem>
        {onSaveToDrive ? (
          <DropdownMenuItem onClick={onSaveToDrive}>
            <CloudUpload aria-hidden />
            {t('drive.saveToDrive')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <SunMoon aria-hidden />
            {t('common:theme.label')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup value={choice} onValueChange={(v: unknown) => setChoice(v as ThemeChoice)}>
              <DropdownMenuRadioItem value="light">{t('common:theme.light')}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="dark">{t('common:theme.dark')}</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="system">{t('common:theme.system')}</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Languages aria-hidden />
            {t('common:language.label')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={i18n.language}
              onValueChange={(v: unknown) => {
                const lang = supportedLanguages.find((l) => l === v);
                if (lang) void chooseLanguage(i18n, lang);
              }}
            >
              {supportedLanguages.map((l) => (
                <DropdownMenuRadioItem key={l} value={l} lang={l}>
                  {languageNames[l]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
