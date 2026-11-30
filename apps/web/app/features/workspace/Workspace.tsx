import type { CompileChoices, PdfBox, ProjectSession, WordCount } from '@core/application';
import { ENGINE_KINDS, readEngine, type Diagnostic } from '@core/domain';
import type { FormatCommand } from '@lib/editor';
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
  buttonVariants,
} from '@lib/ui';
import type { TextRange } from '@core/domain';
import { ArrowLeft, CloudUpload, Command, Download, Eye, HistoryIcon, Languages, MessageSquare, MoreHorizontal, Package, Play, Share2, SlidersHorizontal, SpellCheck, SunMoon, WholeWord } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { usePanelRef } from 'react-resizable-panels';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useServices } from '../../composition/services';
import { useThemeStore, type ThemeChoice } from '../../state/theme';
import { useWorkspaceStore } from '../../state/workspace';
// The parts opened later load then (apps/web/CODE-SPLITTING.md): same names and props as the features' own.
import {
  ChatPane,
  CommandPalette,
  HistoryView,
  NewFromZoteroDialog,
  ProjectEditorSettings,
  ReviewPanel,
  ShareDialog,
  WordCountDialog,
  historyPart,
  preloadMoreMenu,
  reviewPart,
  sharePart,
} from '../../lazy/workspace';
import { ChatButton } from '../chat/ChatButton';
import { chatConnection, useChatUnread, useOnline } from '../chat/hooks';
import { titleWithUnread } from '../chat/model';
import { CollabBanner, CollabStatus } from '../collab/CollabStatus';
import { CompileLog } from '../compile-log/CompileLog';
import { CompileChoicesMenu } from '../compile-tools/CompileChoicesMenu';
import { LocateModel } from '../compile-tools/locate';
import { NOTICE_MS, useLocateNotice } from '../compile-tools/LocateNotice';
import { ProjectCompletion } from '../editor-aids/completion';
import type { EditorSettingsFocus } from '../editor-aids/EditorSettingsDialog';
import { deviceEditorSettings, useEditorSettings, type EditorSettingsStore } from '../editor-aids/settings';
import { windowShortcut } from '../editor-aids/shortcuts';
import { signInFromClick, useAuthState, useCollabState, useRole, useSyncOnFocus, useSyncState } from '../drive/hooks';
import { FileTree, type TreeCommands } from '../file-tree/FileTree';
import { useFileLinks } from '../references/model';
import { useFollowDraft } from '../review/follow-draft';
import { DraftStore, ReviewFeed, ReviewSelection, type ReviewSnapshot } from '../review/model';
import { useLatch, useSpellingSwitch } from '../spelling/hooks';
import { isLatexPath } from '../spelling/language';
import { ProjectSpellingSource } from '../spelling/source';
import { canBeVisual } from '../visual/commands';
import { appMath, useChatMathLoader, type MathLoading } from '../visual/math';
import { CompileStatus } from './CompileStatus';
import { EditorPane, EditorRegistry } from './EditorPane';
import { useCompileState, useCompileStats, useFiles, useFinishedCompiles, useSettings } from './hooks';
import { PdfPane, pdfOf } from './PdfPane';
import { SaveIndicator, useSaveState } from './SaveIndicator';
import { hasChangesNotInDrive } from './unsaved';
import { SyncBanner } from './SyncBanner';

/** One value of the review feed; the component draws again only when that value changes. */
function useFeedValue<T>(feed: ReviewFeed, pick: (s: ReviewSnapshot) => T): T {
  return useSyncExternalStore(feed.subscribe, () => pick(feed.getSnapshot()));
}
const pickCounts = (s: ReviewSnapshot) => s.counts;
const pickTracking = (s: ReviewSnapshot) => s.tracking;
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

export interface WorkspaceProps {
  session: ProjectSession;
  /** The clock and time zone of the history's days and times (stories fix them). */
  now?: () => number;
  timeZone?: string;
  /** Stories: how long a located box (PDF) and a revealed line (editor) stay marked; Infinity holds them. */
  testMarkDurationMs?: number;
  /** Stories: how long a "nothing found" note stays; Infinity holds it. */
  testNoticeMs?: number;
  /** Where the editor settings are kept: this browser's (the default), or a story's own. */
  editorSettingsStore?: EditorSettingsStore;
  /** The formula typesetter (visual mode and chat): the page's MathJax, imported on first need, or a story's stand-in. */
  math?: MathLoading;
}

/** `/p/:id`: file tree, editor and log, PDF; or the history in place of the editor and PDF. */
export function Workspace({ session, now, timeZone, testMarkDurationMs, testNoticeMs, editorSettingsStore = deviceEditorSettings, math = appMath }: WorkspaceProps) {
  const t = useT('editor');
  const { monitor, app, drive, collab } = useServices();
  const navigate = useNavigate();
  const files = useFiles(session.document);
  const settings = useSettings(session.document);
  // The engine a compile uses: a project that asks for LuaLaTeX shows XeLaTeX (the compile log says why).
  const engine = readEngine(settings.engine).engine;
  // The tab title follows the project name, also when it is renamed here; unread chat messages come first ("(3) ").
  const appName = t('common:appName');
  const chatUnread = useChatUnread(session.chat);
  useEffect(() => {
    document.title = titleWithUnread(`${settings.name} · ${appName}`, chatUnread);
  }, [settings.name, appName, chatUnread]);
  const state = useCompileState(session);
  const stats = useCompileStats(session, monitor);
  const compiles = useFinishedCompiles(session);
  // The clock of tracked edits (stories fix it): the first one given, so a new function on every render changes nothing.
  const [clock] = useState(() => now ?? Date.now);
  // Comments and track changes, per session: the selection shared by the panel and the editors, the comment being written, the snapshots.
  const { selection, drafts, feed } = useMemo(
    () => ({ selection: new ReviewSelection(), drafts: new DraftStore(), feed: new ReviewFeed(session.review, session.document, () => session.review.author()) }),
    [session],
  );
  // Read on every render; the account's state is subscribed to so a sign-in or sign-out draws again.
  const auth = useAuthState(app.auth);
  // The chat's author id of this account: its email in lower case ('' signed out), as the session writes it.
  const chatMe = 'account' in auth ? auth.account.email.toLowerCase() : '';
  const me = session.review.author();
  const registry = useMemo(
    () => new EditorRegistry(session, collab !== null, { selection, author: () => session.review.author(), now: clock }),
    [session, collab, selection, clock],
  );
  // Editor aids (M4e): this device's editor settings, one completion source for every editor of the project, the symbol palette.
  const editorSettings = useEditorSettings(editorSettingsStore);
  const completion = useMemo(() => new ProjectCompletion(session.index), [session]);
  useEffect(() => completion.start(), [completion]);
  const [editorSettingsOpen, setEditorSettingsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState<EditorSettingsFocus | null>(null);
  const openEditorSettings = useCallback((focus: EditorSettingsFocus | null = null) => {
    setSettingsFocus(focus);
    setEditorSettingsOpen(true);
  }, []);
  // Spell check (M4f): one source for every LaTeX editor of the project; a word "Add to my words" could not keep is said in words.
  const spellSource = useMemo(() => new ProjectSpellingSource(session.spelling), [session]);
  useEffect(() => spellSource.start(), [spellSource]);
  useEffect(() => spellSource.onRefused((word, why) => toast.error(t(`spellcheck.refused.${why}`, { word }))), [spellSource, t]);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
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

  // Compile tools (M4d). The choices: this device's, read again after each change (the session has no listener).
  const [read, setRead] = useState(() => ({ session, choices: session.getCompileChoices() }));
  const choices: CompileChoices = read.session === session ? read.choices : session.getCompileChoices();
  const setChoices = useCallback(
    (patch: Partial<CompileChoices>) => {
      session.setCompileChoices(patch);
      setRead({ session, choices: session.getCompileChoices() });
    },
    [session],
  );
  const [wordCount, setWordCount] = useState<WordCount | null>(null);
  const openWordCount = useCallback(() => setWordCount(session.wordCount()), [session]);
  // Jumps between the source and the PDF; see compile-tools/locate.ts for what they do after an edit.
  const locator = useMemo(() => new LocateModel(session), [session]);
  useEffect(() => locator.start(), [locator]);
  const subscribeLocate = useCallback((onChange: () => void) => session.locate.onChange(onChange), [session]);
  const locateReady = useSyncExternalStore(subscribeLocate, () => session.locate.available());
  const [highlight, setHighlight] = useState<{ box: PdfBox; token: number } | null>(null);
  const highlightToken = useRef(0);
  const { notice, show: showNotice, clear: clearNotice } = useLocateNotice(testNoticeMs ?? NOTICE_MS);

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

  const showInPdf = useCallback(
    (path: string, place: { line: number; column: number }) => {
      const found = locator.toPdf(path, place.line, place.column);
      if (found.kind !== 'found') {
        showNotice('editor', found.kind === 'not-ready' ? 'not-ready' : 'nothing-in-pdf');
        return;
      }
      clearNotice();
      highlightToken.current += 1;
      setHighlight({ box: found.box, token: highlightToken.current });
    },
    [locator, showNotice, clearNotice],
  );

  const showInSource = useCallback(
    (p: { page: number; x: number; y: number }) => {
      const found = locator.toSource(p.page, p.x, p.y);
      if (found.kind !== 'found') {
        showNotice('pdf', found.kind === 'not-ready' ? 'not-ready' : 'nothing-in-source');
        return;
      }
      clearNotice();
      openFile(found.path, false);
      // The editor mounts on a later frame when the file was not open yet.
      const reveal = (tries: number) => {
        const api = registry.api(found.path);
        if (api) api.reveal(found.line, found.column ?? undefined, { focus: true });
        else if (tries > 0) requestAnimationFrame(() => reveal(tries - 1));
      };
      requestAnimationFrame(() => reveal(10));
    },
    [locator, showNotice, clearNotice, openFile, registry],
  );
  const showActiveInPdf = useCallback(() => {
    const current = store().active;
    if (current !== null) registry.api(current)?.showInPdf();
  }, [registry, store]);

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

  // Keyboard: Ctrl/Cmd+S or Ctrl/Cmd+Enter recompiles; Ctrl/Cmd+K or Ctrl/Cmd+Shift+P opens the palette
  // (exactly those: editor-aids/shortcuts.ts).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const shortcut = windowShortcut(e);
      if (shortcut === 'compile') {
        e.preventDefault();
        session.compileNow();
      } else if (shortcut === 'palette') {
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
  const save = useSaveState(session);
  // A viewer (the Drive file was shared with this account to read) changes nothing.
  const role = useRole(session);
  const readOnly = role === 'viewer';
  const [shareOpen, setShareOpen] = useState(false);
  // Zotero (M4c): the linked files are marked in the tree; "New file from Zotero" is for editors.
  const fileLinks = useFileLinks(session);
  // The checker loads once this device's switch is on and a LaTeX file is open in an editor that can be typed in (then stays loaded).
  const latexEditorOpen = !readOnly && openFiles.some((p) => isLatexPath(p) && files.get(p)?.kind === 'text' && !fileLinks.has(p));
  const latexSeen = useLatch(latexEditorOpen, session);
  useSpellingSwitch(session, editorSettings.spellCheck && latexSeen);
  const toggleSpellCheck = useCallback(() => editorSettingsStore.set({ spellCheck: !editorSettingsStore.get().spellCheck }), [editorSettingsStore]);
  const [zoteroOpen, setZoteroOpen] = useState(false);
  // The history takes the place of the editor and the PDF; they stay mounted (and live) behind it.
  const [historyOpen, setHistoryOpen] = useState(false);
  const closeHistory = useCallback(() => {
    setHistoryOpen(false);
    // Back to the control that opened it (found by its slot: the tooltip trigger owns the element's ref).
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-slot="history-open"]')?.focus());
  }, []);
  useWarnBeforeUnload(drive !== null && !readOnly && hasChangesNotInDrive(save, sync));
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

  // Review: the panel beside the editor, the counts in the tree, the switch's state above the editor.
  const [reviewOpen, setReviewOpen] = useState<{ focus: boolean } | null>(null);
  const reviewCounts = useFeedValue(feed, pickCounts);
  const tracking = useFeedValue(feed, pickTracking);
  const activeIsText = active !== null && files.get(active)?.kind === 'text';
  useEffect(() => {
    feed.setPath(activeIsText ? active : null);
  }, [feed, active, activeIsText]);
  // A selected item that is gone (accepted, deleted, here or by someone else) is let go quietly; resolved threads draw no mark.
  useEffect(() => {
    const apply = () => {
      const s = feed.getSnapshot();
      selection.keepOnly(s.ids);
      selection.setHidden(s.resolvedIds);
    };
    apply();
    return feed.subscribe(apply);
  }, [feed, selection]);
  useFollowDraft(drafts, session.document);
  const closeReview = useCallback(() => {
    setReviewOpen(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-slot="review-open"]')?.focus());
  }, []);
  const onSelectMark = useCallback(
    (id: string) => {
      selection.select(id, 'editor');
      setReviewOpen((o) => o ?? { focus: false });
    },
    [selection],
  );
  const onAddComment = useCallback(
    (path: string, range: TextRange) => {
      let text: string;
      try {
        text = session.document.readText(path);
      } catch {
        return;
      }
      drafts.start(path, range, text);
      setReviewOpen((o) => o ?? { focus: false });
    },
    [session, drafts],
  );
  const turnOffTracking = useCallback(() => {
    try {
      session.review.setTracking(false);
      feed.refresh();
    } catch {
      toast.error(t('review.errors.readOnly'));
    }
  }, [session, feed, t]);

  // Chat (M4i): the pane beside the editor; its unread count is on its button and in the title.
  const [chatOpen, setChatOpen] = useState<{ focus: boolean } | null>(null);
  const chatConnectionState = chatConnection(useCollabState(session), useOnline());
  const closeChat = useCallback(() => {
    setChatOpen(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-slot="chat-open"]')?.focus());
  }, []);
  const toggleChat = useCallback(() => (chatOpen ? closeChat() : setChatOpen({ focus: true })), [chatOpen, closeChat]);
  // The chat typesets its formulas with the same MathJax as the visual mode (loaded once, on first need).
  const chatMath = useChatMathLoader(math);

  // Visual mode (M4h): this device's choice; the formatting commands act on the shown editor and give it the focus back.
  const setEditorMode = useCallback((mode: 'source' | 'visual') => editorSettingsStore.set({ mode }), [editorSettingsStore]);
  const formattable = activeIsText && active !== null && canBeVisual(active) && !readOnly && !fileLinks.has(active);
  const formatActive = useCallback(
    (command: FormatCommand) => {
      // After the palette closes (it gives the focus back first), so the editor keeps it.
      requestAnimationFrame(() => {
        const current = store().active;
        const api = current === null ? null : registry.api(current);
        api?.format(command);
        api?.focus();
      });
    },
    [registry, store],
  );

  const texFiles = useMemo(() => [...files].filter(([p, e]) => e.kind === 'text' && /\.tex$/i.test(p)).map(([p]) => p).sort(), [files]);

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      <header aria-label={t('topBar.label')} className="flex h-11 shrink-0 items-center gap-1 border-b px-2">
        <Tooltip>
          {/* A link for everyone, assistive technology included: it goes to another page. */}
          <TooltipTrigger render={<Link to="/projects" aria-label={t('backToProjects')} className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })} />}>
            <ArrowLeft aria-hidden />
          </TooltipTrigger>
          <TooltipContent>{t('backToProjects')}</TooltipContent>
        </Tooltip>
        <ProjectName session={session} name={settings.name} readOnly={readOnly} />
        {readOnly ? <ReadOnlyBadge /> : null}
        <SaveIndicator session={session} />
        <CollabStatus session={session} onOpenFile={(path) => openFile(path, true)} />
        <div className="ms-auto flex min-w-0 items-center gap-1">
          <CompileStatus state={state} stats={stats} compiles={compiles} onClick={() => setLogOpen(true, 'diagnostics')} />
          <Select
            items={ENGINE_KINDS.map((e) => ({ value: e, label: t(`common:engines.${e}`) }))}
            value={engine}
            disabled={readOnly}
            onValueChange={(value) => {
              if (value === 'pdflatex' || value === 'xelatex') session.document.setSettings({ engine: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={t('engine.label')} title={t('engine.hint')} className="w-28 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENGINE_KINDS.map((e) => (
                <SelectItem key={e} value={e}>
                  {t(`common:engines.${e}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            items={texFiles.map((p) => ({ value: p, label: p }))}
            value={texFiles.includes(settings.mainFile) ? settings.mainFile : null}
            disabled={readOnly}
            onValueChange={(value) => {
              if (typeof value === 'string') session.document.setSettings({ mainFile: value });
            }}
          >
            <SelectTrigger size="sm" aria-label={t('mainFile.label')} title={t('mainFile.hint')} className="max-w-40 min-w-28 font-mono text-xs [&>span]:truncate">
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
          <CompileChoicesMenu choices={choices} onChange={setChoices} />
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
          {/* A toggle: pressed while the history is shown. A title, like Recompile, so its slot stays its own. */}
          {/* A toggle, like History: pressed while the review panel is shown beside the editor. */}
          <Button
            variant={reviewOpen ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={reviewOpen !== null}
            title={t('review.open')}
            data-slot="review-open"
            onPointerEnter={reviewPart.preload}
            onFocus={reviewPart.preload}
            onClick={() => (reviewOpen ? closeReview() : setReviewOpen({ focus: true }))}
          >
            <MessageSquare aria-hidden />
            <span className="sr-only 2xl:not-sr-only">{t('review.open')}</span>
          </Button>
          <ChatButton open={chatOpen !== null} unread={chatUnread} onClick={toggleChat} />
          <Button
            variant={historyOpen ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={historyOpen}
            title={t('history.open')}
            data-slot="history-open"
            onPointerEnter={historyPart.preload}
            onFocus={historyPart.preload}
            onClick={() => (historyOpen ? closeHistory() : setHistoryOpen(true))}
          >
            <HistoryIcon aria-hidden />
            {/* Icon only below 1,536 px, like Share: the bar is full at 1,280 px. */}
            <span className="sr-only 2xl:not-sr-only">{t('history.open')}</span>
          </Button>
          {collab ? (
            <Tooltip>
              <TooltipTrigger render={<Button variant="outline" size="sm" onClick={() => setShareOpen(true)} onPointerEnter={sharePart.preload} onFocus={sharePart.preload} data-slot="share-open" />}>
                <Share2 aria-hidden />
                {/* Icon only below 1,536 px: the bar is full at 1,280 px with the live state and the people in it. */}
                <span className="sr-only 2xl:not-sr-only">{t('share.open')}</span>
              </TooltipTrigger>
              <TooltipContent>{t('share.open')}</TooltipContent>
            </Tooltip>
          ) : null}
          <MoreMenu
            onPalette={() => store().setPalette(true)}
            onSaveToDrive={drive && sync.status === 'local-only' ? saveToDrive : null}
            onPrepareSignIn={() => app.auth.prepare()}
            onWordCount={openWordCount}
            onEditorSettings={() => openEditorSettings()}
            onSpellLanguage={() => openEditorSettings('spellLanguage')}
          />
        </div>
      </header>
      <SyncBanner session={session} />
      <CollabBanner session={session} />
      {collab ? <ShareDialog session={session} name={settings.name} open={shareOpen} onOpenChange={setShareOpen} /> : null}
      <WordCountDialog count={wordCount} onOpenChange={(open) => (open ? null : setWordCount(null))} />
      <ProjectEditorSettings
        session={session}
        readOnly={readOnly}
        open={editorSettingsOpen}
        onOpenChange={setEditorSettingsOpen}
        settings={editorSettings}
        onChange={(patch) => editorSettingsStore.set(patch)}
        focus={settingsFocus}
      />
      {readOnly ? null : <NewFromZoteroDialog session={session} files={files} open={zoteroOpen} onOpenChange={setZoteroOpen} onOpenFile={(path) => openFile(path, true)} />}

      {historyOpen ? (
        <HistoryView history={session.history} document={session.document} readOnly={readOnly} onClose={closeHistory} now={now} timeZone={timeZone} />
      ) : null}
      {/* A wrapper: the panel group sets its own inline display. */}
      <div className={historyOpen ? 'hidden' : 'flex min-h-0 flex-1'} data-slot="workspace-panes">
        <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
          <ResizablePanel id="files" defaultSize="17%" minSize="10%" maxSize="35%" collapsible collapsedSize="0%">
            <FileTree
              session={session}
              files={files}
              readOnly={readOnly}
              mainFile={settings.mainFile}
              reviewCounts={reviewCounts}
              links={fileLinks}
              onNewFromZotero={readOnly ? undefined : () => setZoteroOpen(true)}
              onOpen={openFile}
              onBeforeRename={(from, to) => registry.renamed(from, to)}
              commandsRef={treeCommands}
            />
          </ResizablePanel>
          <ResizableHandle aria-label={t('panes.resize')} />
          <ResizablePanel id="source" defaultSize="41%" minSize="20%">
            <ResizablePanelGroup orientation="vertical">
              <ResizablePanel id="editor" minSize="20%">
                <EditorPane
                  session={session}
                  registry={registry}
                  files={files}
                  diagnostics={lastDone?.diagnostics ?? []}
                  readOnly={readOnly}
                  tracking={tracking}
                  onTurnOffTracking={turnOffTracking}
                  onSelectMark={onSelectMark}
                  onAddComment={onAddComment}
                  now={now}
                  onShowInPdf={showInPdf}
                  notice={notice}
                  {...(testMarkDurationMs === undefined ? {} : { testRevealDurationMs: testMarkDurationMs })}
                  editorSettings={editorSettings}
                  completion={completion}
                  symbolsOpen={symbolsOpen}
                  {...(readOnly ? {} : { onSymbolsOpenChange: setSymbolsOpen })}
                  onOpenSettings={() => openEditorSettings()}
                  {...(editorSettings.spellCheck ? { spelling: spellSource } : {})}
                  onEditorModeChange={setEditorMode}
                  math={math}
                />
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
          {reviewOpen ? (
            <>
              <ResizableHandle aria-label={t('panes.resize')} />
              <ResizablePanel id="review" defaultSize="24%" minSize="16%" maxSize="40%">
                <ReviewPanel
                  review={session.review}
                  feed={feed}
                  selection={selection}
                  drafts={drafts}
                  readOnly={readOnly}
                  me={me}
                  onClose={closeReview}
                  now={now}
                  timeZone={timeZone}
                  focusOnOpen={reviewOpen.focus}
                />
              </ResizablePanel>
            </>
          ) : null}
          {chatOpen ? (
            <>
              <ResizableHandle aria-label={t('panes.resize')} />
              <ResizablePanel id="chat" defaultSize="24%" minSize="16%" maxSize="40%">
                <ChatPane
                  key={session.id}
                  chat={session.chat}
                  me={chatMe}
                  readOnly={readOnly}
                  connection={chatConnectionState}
                  onClose={closeChat}
                  active={!historyOpen}
                  now={now}
                  timeZone={timeZone}
                  focusOnOpen={chatOpen.focus}
                  math={chatMath}
                />
              </ResizablePanel>
            </>
          ) : null}
          <ResizableHandle aria-label={t('panes.resize')} />
          <ResizablePanel id="pdf" defaultSize="42%" minSize="20%">
            <PdfPane
              state={state}
              pdf={pdf}
              onRetry={recompile}
              onShowLog={() => setLogOpen(true, 'diagnostics')}
              choices={choices}
              onChoicesChange={setChoices}
              highlight={highlight}
              onLocate={showInSource}
              locateReady={locateReady}
              notice={notice}
              {...(testMarkDurationMs === undefined ? {} : { testHighlightDurationMs: testMarkDurationMs })}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={(open) => store().setPalette(open)}
        files={files}
        autoCompile={autoCompile}
        engine={engine}
        hasPdf={pdf !== null}
        reviewOpen={reviewOpen !== null}
        chatOpen={chatOpen !== null}
        readOnly={readOnly}
        symbolsOpen={symbolsOpen}
        spellCheck={editorSettings.spellCheck}
        editorMode={editorSettings.mode}
        formatting={formattable}
        actions={{
          recompile,
          setAutoCompile,
          downloadPdf,
          exportZip: () => void exportZip(),
          newFile: () => treeCommands.current?.newFile(),
          uploadFiles: () => treeCommands.current?.upload(),
          showLog: () => setLogOpen(true),
          toggleReview: () => (reviewOpen ? closeReview() : setReviewOpen({ focus: true })),
          toggleChat,
          // The history hides the PDF: back to the PDF first, then the jump, once it is drawn again.
          showInPdf: () => {
            if (historyOpen) setHistoryOpen(false);
            requestAnimationFrame(() => showActiveInPdf());
          },
          wordCount: openWordCount,
          editorSettings: () => openEditorSettings(),
          spellLanguage: () => openEditorSettings('spellLanguage'),
          toggleSpellCheck,
          myWords: () => openEditorSettings('myWords'),
          // After the palette closes (it gives the focus back first), so the search field can take it.
          toggleSymbols: () => requestAnimationFrame(() => setSymbolsOpen((open) => !open)),
          setEditorMode,
          format: formatActive,
          setEngine: (next) => session.document.setSettings({ engine: next }),
          openFile: (path) => openFile(path, true),
          back: () => void navigate('/projects'),
        }}
      />
    </div>
  );
}

/**
 * Asks before the tab closes while `on`: a linked project has changes that are not
 * in Google Drive yet. Never for a project only on this device, never when all is saved.
 */
function useWarnBeforeUnload(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older browsers ask only when returnValue is set.
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [on]);
}

/** Said in words, not by greying alone: this account can only view the project. */
function ReadOnlyBadge() {
  const t = useT('editor');
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-slot="read-only"
            tabIndex={0}
            className="flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-xs font-medium text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 [&>svg]:size-3.5"
          />
        }
      >
        <Eye aria-hidden />
        {t('readOnly.badge')}
        <span className="sr-only">{t('readOnly.detail')}</span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{t('readOnly.detail')}</TooltipContent>
    </Tooltip>
  );
}

function ProjectName({ session, name, readOnly }: { session: ProjectSession; name: string; readOnly: boolean }) {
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
  if (readOnly) {
    return (
      <h1 className="h-7 max-w-64 min-w-24 shrink-[1000] truncate px-2 text-sm leading-7 font-medium" title={name}>
        {name}
      </h1>
    );
  }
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
      // The name gives way first when the bar is full (it is cut with an ellipsis and its title
      // holds it whole): the controls on the right are never pushed out of the window.
      className="h-7 max-w-64 min-w-24 shrink-[1000] truncate rounded-md px-2 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <h1 className="truncate">{name}</h1>
    </button>
  );
}

function MoreMenu({
  onPalette,
  onSaveToDrive,
  onPrepareSignIn,
  onWordCount,
  onEditorSettings,
  onSpellLanguage,
}: {
  onPalette(): void;
  onSaveToDrive: (() => void) | null;
  onPrepareSignIn(): void;
  onWordCount(): void;
  onEditorSettings(): void;
  onSpellLanguage(): void;
}) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const choice = useThemeStore((s) => s.choice);
  const setChoice = useThemeStore((s) => s.setChoice);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            data-slot="more-menu"
            aria-label={t('common:actions.more')}
            title={t('common:actions.more')}
            onPointerEnter={preloadMoreMenu}
            onFocus={preloadMoreMenu}
          />
        }
      >
        <MoreHorizontal aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuItem onClick={onPalette}>
          <Command aria-hidden />
          {t('palette.open')}
          <kbd className="ms-auto text-xs text-muted-foreground">{PALETTE_SHORTCUT}</kbd>
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onWordCount} data-action="word-count">
          <WholeWord aria-hidden />
          {t('compileTools.wordCount.open')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onEditorSettings} data-action="editor-settings">
          <SlidersHorizontal aria-hidden />
          {t('editorAids.settings.open')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onSpellLanguage} data-action="spell-language">
          <SpellCheck aria-hidden />
          {t('spellcheck.menu.language')}
        </DropdownMenuItem>
        {onSaveToDrive ? (
          <DropdownMenuItem onClick={onSaveToDrive} onPointerEnter={onPrepareSignIn} onFocus={onPrepareSignIn}>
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
