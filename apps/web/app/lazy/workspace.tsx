import type { ProjectSession } from '@core/application';
import type { ComponentProps } from 'react';
import type { ChatPane as ChatPaneComponent } from '../features/chat/ChatPane';
import type { ShareDialog as ShareDialogComponent } from '../features/collab/ShareDialog';
import type { WordCountDialog as WordCountDialogComponent } from '../features/compile-tools/WordCountDialog';
import type { SymbolPalette as SymbolPaletteComponent } from '../features/editor-aids/SymbolPalette';
import type { HistoryView as HistoryViewComponent } from '../features/history/HistoryView';
import type { NewFromZoteroDialog as NewFromZoteroDialogComponent } from '../features/references/NewFromZoteroDialog';
import type { ReviewPanel as ReviewPanelComponent } from '../features/review/ReviewPanel';
import type { ProjectEditorSettings as ProjectEditorSettingsComponent } from '../features/spelling/ProjectEditorSettings';
import type { FormatToolbar as FormatToolbarComponent } from '../features/visual/FormatToolbar';
import type { InsertFigureDialog as InsertFigureDialogComponent } from '../features/visual/InsertFigureDialog';
import type { InsertTableDialog as InsertTableDialogComponent } from '../features/visual/InsertTableDialog';
import type { CommandPalette as CommandPaletteComponent } from '../features/workspace/CommandPalette';
import { feature, Lazy } from './feature';

export const historyPart = feature('history', () => import('../features/history/HistoryView'));
export const reviewPart = feature('review', () => import('../features/review/ReviewPanel'));
export const chatPart = feature('chat', () => import('../features/chat/ChatPane'));
export const sharePart = feature('share', () => import('../features/collab/ShareDialog'));
export const wordCountPart = feature('word-count', () => import('../features/compile-tools/WordCountDialog'));
export const settingsPart = feature('editor-settings', () => import('../features/spelling/ProjectEditorSettings'));
export const zoteroPart = feature('zotero', () => import('../features/references/NewFromZoteroDialog'));
export const palettePart = feature('command-palette', () => import('../features/workspace/CommandPalette'));
export const symbolsPart = feature('symbols', () => import('../features/editor-aids/SymbolPalette'));
export const formatToolbarPart = feature('format-toolbar', () => import('../features/visual/FormatToolbar'));
export const insertFigurePart = feature('insert-figure', () => import('../features/visual/InsertFigureDialog'));
export const insertTablePart = feature('insert-table', () => import('../features/visual/InsertTableDialog'));

export function preloadMoreMenu(): void {
  palettePart.preload();
  wordCountPart.preload();
  settingsPart.preload();
}

export function HistoryView(props: ComponentProps<typeof HistoryViewComponent>) {
  return (
    <Lazy part={historyPart} wanted wait="fill" onClose={props.onClose}>
      {(m) => <m.HistoryView {...props} />}
    </Lazy>
  );
}

export function ReviewPanel(props: ComponentProps<typeof ReviewPanelComponent>) {
  return (
    <Lazy part={reviewPart} wanted wait="fill" onClose={props.onClose}>
      {(m) => <m.ReviewPanel {...props} />}
    </Lazy>
  );
}

export function ChatPane(props: ComponentProps<typeof ChatPaneComponent>) {
  return (
    <Lazy part={chatPart} wanted wait="fill" onClose={props.onClose}>
      {(m) => <m.ChatPane {...props} />}
    </Lazy>
  );
}

export function ShareDialog(props: ComponentProps<typeof ShareDialogComponent>) {
  return (
    <Lazy part={sharePart} wanted={props.open} wait="overlay" onClose={() => props.onOpenChange(false)}>
      {(m) => <m.ShareDialog {...props} />}
    </Lazy>
  );
}

export function WordCountDialog(props: ComponentProps<typeof WordCountDialogComponent>) {
  return (
    <Lazy part={wordCountPart} wanted={props.count !== null} wait="overlay" onClose={() => props.onOpenChange(false)}>
      {(m) => <m.WordCountDialog {...props} />}
    </Lazy>
  );
}

export function ProjectEditorSettings(props: ComponentProps<typeof ProjectEditorSettingsComponent>) {
  return (
    <Lazy part={settingsPart} wanted={props.open} wait="overlay" onClose={() => props.onOpenChange(false)}>
      {(m) => <m.ProjectEditorSettings {...props} />}
    </Lazy>
  );
}

export function NewFromZoteroDialog(props: ComponentProps<typeof NewFromZoteroDialogComponent>) {
  return (
    <Lazy part={zoteroPart} wanted={props.open} wait="overlay" onClose={() => props.onOpenChange(false)}>
      {(m) => <m.NewFromZoteroDialog {...props} />}
    </Lazy>
  );
}

export function CommandPalette(props: ComponentProps<typeof CommandPaletteComponent>) {
  return (
    <Lazy part={palettePart} wanted={props.open} wait="overlay" onClose={() => props.onOpenChange(false)}>
      {(m) => <m.CommandPalette {...props} />}
    </Lazy>
  );
}

export function SymbolPalette(props: ComponentProps<typeof SymbolPaletteComponent>) {
  return (
    <Lazy part={symbolsPart} wanted wait="quiet" onClose={props.onClose}>
      {(m) => <m.SymbolPalette {...props} />}
    </Lazy>
  );
}

const TOOLBAR_BOX = { reserve: 'h-9 shrink-0 border-b bg-background' };

export function FormatToolbar(props: ComponentProps<typeof FormatToolbarComponent>) {
  return (
    <Lazy part={formatToolbarPart} wanted wait={TOOLBAR_BOX}>
      {(m) => <m.FormatToolbar {...props} />}
    </Lazy>
  );
}

export function InsertFigureDialog(props: ComponentProps<typeof InsertFigureDialogComponent>) {
  return (
    <Lazy part={insertFigurePart} wanted wait="overlay" onClose={props.onClosed}>
      {(m) => <m.InsertFigureDialog {...props} />}
    </Lazy>
  );
}

export function InsertTableDialog(props: ComponentProps<typeof InsertTableDialogComponent>) {
  return (
    <Lazy part={insertTablePart} wanted wait="overlay" onClose={props.onClosed}>
      {(m) => <m.InsertTableDialog {...props} />}
    </Lazy>
  );
}

export function retrySpelling(session: ProjectSession): void {
  session.spelling.setEnabled(false);
  session.spelling.setEnabled(true);
}
