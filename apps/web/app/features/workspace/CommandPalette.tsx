import type { DocEntry } from '@core/application';
import type { EngineKind } from '@core/domain';
import { chooseLanguage, languageNames, supportedLanguages, useT } from '@lib/i18n';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@lib/ui';
import { ArrowLeft, ArrowRightToLine, BookA, Cpu, Download, FilePlus, FileText, Languages, ListTree, MessageSquare, MessagesSquare, Moon, Package, Play, Sigma, SlidersHorizontal, SpellCheck, Sun, Upload, WholeWord } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useTheme, useThemeStore } from '../../state/theme';

const ENGINES: readonly EngineKind[] = ['pdflatex', 'xelatex', 'lualatex'];

export interface PaletteActions {
  recompile(): void;
  setAutoCompile(on: boolean): void;
  downloadPdf(): void;
  exportZip(): void;
  newFile(): void;
  uploadFiles(): void;
  showLog(): void;
  /** Shows or hides the review panel. */
  toggleReview(): void;
  /** Shows or hides the chat pane. */
  toggleChat(): void;
  /** "Show in PDF" at the cursor of the file shown. */
  showInPdf(): void;
  wordCount(): void;
  /** Opens the editor settings (this device's). */
  editorSettings(): void;
  /** Shows or hides the symbol palette below the editor. */
  toggleSymbols(): void;
  /** Opens the editor settings at the project's spell check language. */
  spellLanguage(): void;
  /** Turns this device's spell check on or off. */
  toggleSpellCheck(): void;
  /** Opens the editor settings at "My words". */
  myWords(): void;
  setEngine(engine: EngineKind): void;
  openFile(path: string): void;
  back(): void;
}

/** Ctrl/Cmd+K: every workspace command, and every file, by name. */
export function CommandPalette({
  open,
  onOpenChange,
  files,
  autoCompile,
  engine,
  hasPdf,
  reviewOpen = false,
  chatOpen = false,
  readOnly = false,
  symbolsOpen = false,
  spellCheck = true,
  actions,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  files: ReadonlyMap<string, DocEntry>;
  autoCompile: boolean;
  engine: EngineKind;
  hasPdf: boolean;
  /** The review panel is shown: the command hides it. */
  reviewOpen?: boolean;
  /** The chat pane is shown: the command hides it. */
  chatOpen?: boolean;
  /** A viewer: no command that changes the project. */
  readOnly?: boolean;
  /** The symbol palette is shown: the command hides it. Not offered to a viewer. */
  symbolsOpen?: boolean;
  /** This device's spell check is on: the command turns it off. */
  spellCheck?: boolean;
  actions: PaletteActions;
}) {
  const t = useT('editor');
  const { i18n } = useTranslation();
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
              <CommandItem key={l} lang={l} onSelect={run(() => void chooseLanguage(i18n, l))}>
                <Languages aria-hidden />
                {languageNames[l]}
              </CommandItem>
            ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
