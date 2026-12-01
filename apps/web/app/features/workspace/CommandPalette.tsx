import type { DocEntry } from '@core/application';
import type { EngineKind } from '@core/domain';
import { languageNames, supportedLanguages, useT } from '@lib/i18n';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@lib/ui';
import type { EditorMode, FormatCommand } from '@lib/editor';
import { ArrowLeft, ArrowRightToLine, BookA, Code, Cpu, Download, Eye, FilePlus, FileText, Heading, ImagePlus, Languages, ListTree, MessageSquare, MessagesSquare, Moon, Package, Pilcrow, Play, Sigma, SlidersHorizontal, SpellCheck, Square, Sun, Table, Upload, WholeWord } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme, useThemeStore } from '../../state/theme';
import { useChooseLanguage } from '../settings/language';
import { HEADING_LEVELS, TOOLBAR_GROUPS, commandOf, isInsertCommand, type FormatToolbarCommand } from '../visual/commands';
import { showInsertDialog } from '../visual/insert-dialog';

const ENGINES: readonly EngineKind[] = ['pdflatex', 'xelatex', 'lualatex'];

export interface PaletteActions {
  recompile(): void;
  stopCompile(): void;
  setAutoCompile(on: boolean): void;
  downloadPdf(): void;
  exportZip(): void;
  newFile(): void;
  uploadFiles(): void;
  showLog(): void;
  toggleReview(): void;
  toggleChat(): void;
  showInPdf(): void;
  wordCount(): void;
  editorSettings(): void;
  toggleSymbols(): void;
  spellLanguage(): void;
  toggleSpellCheck(): void;
  myWords(): void;
  setEditorMode(mode: EditorMode): void;
  format(command: FormatCommand): void;
  setEngine(engine: EngineKind): void;
  openFile(path: string): void;
  back(): void;
}

export function CommandPalette({
  open,
  onOpenChange,
  files,
  autoCompile,
  engine,
  hasPdf,
  compiling = false,
  reviewOpen = false,
  chatOpen = false,
  readOnly = false,
  symbolsOpen = false,
  spellCheck = true,
  editorMode = 'source',
  formatting = false,
  actions,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  files: ReadonlyMap<string, DocEntry>;
  autoCompile: boolean;
  engine: EngineKind;
  hasPdf: boolean;
  compiling?: boolean;
  reviewOpen?: boolean;
  chatOpen?: boolean;
  readOnly?: boolean;
  symbolsOpen?: boolean;
  spellCheck?: boolean;
  editorMode?: EditorMode;
  formatting?: boolean;
  actions: PaletteActions;
}) {
  const t = useT('editor');
  const { i18n } = useTranslation();
  const chooseLanguage = useChooseLanguage();
  const setTheme = useThemeStore((s) => s.setChoice);
  const theme = useTheme();
  const run = (fn: () => void) => () => {
    onOpenChange(false);
    fn();
  };
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title={t('palette.title')} description={t('palette.placeholder')}>
      <CommandInput placeholder={t('palette.placeholder')} />
      <CommandList>
        <CommandEmpty>{t('palette.empty')}</CommandEmpty>
        <CommandGroup heading={t('palette.groups.commands')}>
          <CommandItem onSelect={run(actions.recompile)}>
            <Play aria-hidden />
            {t('palette.commands.recompile')}
          </CommandItem>
          {compiling ? (
            <CommandItem onSelect={run(actions.stopCompile)}>
              <Square aria-hidden />
              {t('palette.commands.stopCompile')}
            </CommandItem>
          ) : null}
          <CommandItem onSelect={run(() => actions.setAutoCompile(!autoCompile))}>
            <Cpu aria-hidden />
            {autoCompile ? t('palette.commands.autoCompileOff') : t('palette.commands.autoCompileOn')}
          </CommandItem>
          {hasPdf ? (
            <CommandItem onSelect={run(actions.downloadPdf)}>
              <Download aria-hidden />
              {t('palette.commands.downloadPdf')}
            </CommandItem>
          ) : null}
          <CommandItem onSelect={run(actions.exportZip)}>
            <Package aria-hidden />
            {t('palette.commands.exportZip')}
          </CommandItem>
          {readOnly ? null : (
            <>
              <CommandItem onSelect={run(actions.newFile)}>
                <FilePlus aria-hidden />
                {t('palette.commands.newFile')}
              </CommandItem>
              <CommandItem onSelect={run(actions.uploadFiles)}>
                <Upload aria-hidden />
                {t('palette.commands.uploadFiles')}
              </CommandItem>
            </>
          )}
          <CommandItem onSelect={run(actions.showLog)}>
            <ListTree aria-hidden />
            {t('palette.commands.showLog')}
          </CommandItem>
          <CommandItem onSelect={run(actions.showInPdf)}>
            <ArrowRightToLine aria-hidden />
            {t('compileTools.palette.showInPdf')}
          </CommandItem>
          <CommandItem onSelect={run(actions.wordCount)}>
            <WholeWord aria-hidden />
            {t('compileTools.palette.wordCount')}
          </CommandItem>
          <CommandItem onSelect={run(actions.editorSettings)}>
            <SlidersHorizontal aria-hidden />
            {t('editorAids.palette.settings')}
          </CommandItem>
          {readOnly ? null : (
            <CommandItem onSelect={run(actions.toggleSymbols)}>
              <Sigma aria-hidden />
              {symbolsOpen ? t('editorAids.palette.hideSymbols') : t('editorAids.palette.showSymbols')}
            </CommandItem>
          )}
          <CommandItem onSelect={run(() => actions.setEditorMode(editorMode === 'visual' ? 'source' : 'visual'))} data-action="editor-mode">
            {editorMode === 'visual' ? <Code aria-hidden /> : <Eye aria-hidden />}
            {editorMode === 'visual' ? t('visualBar.palette.code') : t('visualBar.palette.visual')}
          </CommandItem>
          <CommandItem onSelect={run(actions.spellLanguage)}>
            <SpellCheck aria-hidden />
            {t('spellcheck.palette.language')}
          </CommandItem>
          <CommandItem onSelect={run(actions.toggleSpellCheck)}>
            <SpellCheck aria-hidden />
            {spellCheck ? t('spellcheck.palette.turnOff') : t('spellcheck.palette.turnOn')}
          </CommandItem>
          <CommandItem onSelect={run(actions.myWords)}>
            <BookA aria-hidden />
            {t('spellcheck.palette.myWords')}
          </CommandItem>
          <CommandItem onSelect={run(actions.toggleReview)}>
            <MessageSquare aria-hidden />
            {reviewOpen ? t('palette.commands.hideReview') : t('palette.commands.showReview')}
          </CommandItem>
          <CommandItem onSelect={run(actions.toggleChat)}>
            <MessagesSquare aria-hidden />
            {chatOpen ? t('chat.palette.hide') : t('chat.palette.show')}
          </CommandItem>
          {theme === 'dark' ? (
            <CommandItem onSelect={run(() => setTheme('light'))}>
              <Sun aria-hidden />
              {t('palette.commands.useLightTheme')}
            </CommandItem>
          ) : (
            <CommandItem onSelect={run(() => setTheme('dark'))}>
              <Moon aria-hidden />
              {t('palette.commands.useDarkTheme')}
            </CommandItem>
          )}
          <CommandItem onSelect={run(actions.back)}>
            <ArrowLeft aria-hidden />
            {t('palette.commands.backToProjects')}
          </CommandItem>
        </CommandGroup>
        {formatting && !readOnly ? (
          <CommandGroup heading={t('visualBar.palette.group')}>
            {TOOLBAR_GROUPS.flat()
              .filter((c): c is FormatToolbarCommand => !isInsertCommand(c))
              .map((c) => (
                <CommandItem key={c} onSelect={run(() => actions.format(commandOf(c)))} data-command={c}>
                  <Pilcrow aria-hidden />
                  {t('visualBar.palette.format', { command: t(`visualBar.commands.${c}`) })}
                </CommandItem>
              ))}
            <CommandItem onSelect={run(() => requestAnimationFrame(() => showInsertDialog('figure')))} data-command="insertFigure">
              <ImagePlus aria-hidden />
              {t('visualInsert.figure.palette')}
            </CommandItem>
            <CommandItem onSelect={run(() => requestAnimationFrame(() => showInsertDialog('table')))} data-command="insertTable">
              <Table aria-hidden />
              {t('visualInsert.table.palette')}
            </CommandItem>
            {HEADING_LEVELS.map((level) => (
              <CommandItem key={level} onSelect={run(() => actions.format({ kind: 'heading', level }))} data-level={level}>
                <Heading aria-hidden />
                {t('visualBar.palette.heading', { level: t(`visualBar.heading.${level}`) })}
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}
        {readOnly ? null : (
          <CommandGroup heading={t('palette.groups.engine')}>
            {ENGINES.filter((e) => e !== engine).map((e) => (
              <CommandItem key={e} onSelect={run(() => actions.setEngine(e))}>
                <Cpu aria-hidden />
                {t('palette.commands.useEngine', { engine: t(`common:engines.${e}`) })}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        <CommandGroup heading={t('palette.groups.files')}>
          {[...files.keys()].sort().map((path) => (
            <CommandItem key={path} value={path} onSelect={run(() => actions.openFile(path))}>
              <FileText aria-hidden />
              {t('palette.commands.openFile', { path })}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading={t('palette.groups.language')}>
          {supportedLanguages
            .filter((l) => l !== i18n.language)
            .map((l) => (
              <CommandItem key={l} lang={l} onSelect={run(() => chooseLanguage(l))}>
                <Languages aria-hidden />
                {languageNames[l]}
              </CommandItem>
            ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
