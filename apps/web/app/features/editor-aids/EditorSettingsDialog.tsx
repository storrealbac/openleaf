import { formatKeys, keyBindingCollisions } from '@lib/editor';
import { formatCollisionsOf } from '../visual/commands';
import { useT } from '@lib/i18n';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Switch } from '@lib/ui';
import { Keyboard } from 'lucide-react';
import { useId } from 'react';
import { SpellingSettings, type SpellingSettingsProps } from '../spelling/SpellingSettings';
import { DEFAULT_EDITOR_SETTINGS, FONT_SIZES, KEY_BINDINGS, type EditorSettings, type KeyBindingsChoice } from './settings';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

type ShortcutAction = 'compile' | 'palette' | 'showInPdf' | 'nextMark' | 'previousMark' | 'openMark' | 'addComment';

/** What each of the app's shortcuts does (the names keyBindingCollisions uses). */
const ACTIONS: Readonly<Record<string, ShortcutAction>> = {
  'Mod-s': 'compile',
  'Mod-Enter': 'compile',
  'Mod-k': 'palette',
  'Mod-Shift-p': 'palette',
  'Mod-Alt-Enter': 'showInPdf',
  'Mod-Alt-n': 'nextMark',
  'Mod-Alt-p': 'previousMark',
  'Mod-Alt-o': 'openMark',
  'Mod-Alt-m': 'addComment',
};

/** "Mod-Shift-p" as the keyboard shows it: "Ctrl+Shift+P" (Cmd on macOS). */
export function keyLabel(key: string, mac = isMac): string {
  return key
    .split('-')
    .map((part) => (part === 'Mod' ? (mac ? 'Cmd' : 'Ctrl') : part.length === 1 ? part.toUpperCase() : part))
    .join('+');
}

/**
 * The app's shortcuts a mode keeps for itself inside the editor. None on macOS, where
 * Mod is Cmd and neither mode binds it (see @lib/editor keyBindingCollisions).
 */
export function collisionsOf(mode: KeyBindingsChoice, mac = isMac): readonly string[] {
  return mac ? [] : keyBindingCollisions[mode];
}

/** Where the focus goes when the dialog opens from a spell check command; else the dialog's first control. */
export type EditorSettingsFocus = 'spellLanguage' | 'myWords';

const FOCUS_SLOT: Readonly<Record<EditorSettingsFocus, string>> = { spellLanguage: 'spell-language', myWords: 'my-words' };

/**
 * The editor settings of this device (settings.ts): key bindings with the app shortcuts
 * the chosen mode keeps inside the editor, font size, line wrapping, completion. Each
 * change applies at once to every open editor; there is nothing to save. With `spelling`,
 * also the spell check (M4f, features/spelling): the switch, the project's language and
 * "My words".
 */
export function EditorSettingsDialog({
  open,
  onOpenChange,
  settings,
  onChange,
  mac = isMac,
  spelling,
  focus = null,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  settings: EditorSettings;
  onChange(patch: Partial<EditorSettings>): void;
  /** Stories and tests: how the keys are named (macOS or not). */
  mac?: boolean;
  /** The spell check part; absent, it is not shown. Its switch is `settings.spellCheck`. */
  spelling?: Omit<SpellingSettingsProps, 'enabled' | 'onEnabledChange'>;
  /** The control that gets the focus when the dialog opens. */
  focus?: EditorSettingsFocus | null;
}) {
  const t = useT('editor');
  const ids = { keys: useId(), keysHint: useId(), size: useId(), wrap: useId(), wrapHint: useId(), completion: useId(), completionHint: useId(), collisions: useId() };
  const mode = settings.keyBindings;
  const modeName = t(`editorAids.settings.modes.${mode}`);
  const collisions = collisionsOf(mode, mac);
  // The formatting keys (M4h) a mode keeps: Vim formats with them in insert mode only, Emacs's Ctrl+B moves back.
  const formatCollisions = formatCollisionsOf(mode, mac);
  const total = collisions.length + formatCollisions.length;
  const sizeLabel = (size: number) =>
    size === DEFAULT_EDITOR_SETTINGS.fontSize ? t('editorAids.settings.fontSizeDefault', { size }) : t('editorAids.settings.fontSizeValue', { size });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="editor-settings"
        data-key-bindings={mode}
        className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
        {...(focus ? { initialFocus: () => document.querySelector<HTMLElement>(`[data-slot="editor-settings"] [data-slot="${FOCUS_SLOT[focus]}"]`) ?? true } : {})}
      >
        <DialogHeader>
          <DialogTitle>{t('editorAids.settings.title')}</DialogTitle>
          <DialogDescription>{t('editorAids.settings.description')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span id={ids.keys} className="text-sm font-medium">
                {t('editorAids.settings.keyBindings')}
              </span>
              <Select
                items={KEY_BINDINGS.map((k) => ({ value: k, label: t(`editorAids.settings.modes.${k}`) }))}
                value={mode}
                onValueChange={(value) => {
                  const next = KEY_BINDINGS.find((k) => k === value);
                  if (next) onChange({ keyBindings: next });
                }}
              >
                <SelectTrigger size="sm" aria-labelledby={ids.keys} aria-describedby={ids.keysHint} className="w-52" data-slot="key-bindings">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KEY_BINDINGS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {t(`editorAids.settings.modes.${k}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p id={ids.keysHint} className="text-xs text-muted-foreground">
              {t('editorAids.settings.keyBindingsHint')}
            </p>
            {mode === 'default' ? null : (
              <div
                data-slot="key-binding-collisions"
                data-count={total}
                className="mt-1 flex flex-col gap-1.5 rounded-md border bg-muted/40 p-2.5 text-sm"
                role="group"
                aria-labelledby={ids.collisions}
              >
                {total === 0 ? (
                  <p id={ids.collisions}>{t('editorAids.settings.noCollisions', { mode: modeName })}</p>
                ) : (
                  <>
                    <p id={ids.collisions} className="flex items-start gap-1.5">
                      <Keyboard className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                      {t('editorAids.settings.collisions', { mode: modeName })}
                    </p>
                    <ul className="flex flex-col gap-1 ps-6">
                      {collisions.map((key) => {
                        const action = ACTIONS[key];
                        return (
                          <li key={key} data-key={key} className="flex flex-wrap items-baseline gap-x-2">
                            <kbd className="rounded border bg-background px-1 font-mono text-xs">{keyLabel(key, mac)}</kbd>
                            {action ? <span>{t(`editorAids.shortcuts.${action}`)}</span> : null}
                          </li>
                        );
                      })}
                      {formatCollisions.map((command) => {
                        const key = formatKeys[command];
                        return (
                          <li key={key} data-key={key} data-format={command} className="flex flex-wrap items-baseline gap-x-2">
                            <kbd className="rounded border bg-background px-1 font-mono text-xs">{keyLabel(key, mac)}</kbd>
                            <span>
                              {t(`visualBar.commands.${command}`)}
                              {mode === 'vim' ? <span className="text-muted-foreground"> ({t('visualBar.insertOnly')})</span> : null}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="text-xs text-muted-foreground">{t('editorAids.settings.collisionsReach')}</p>
                  </>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span id={ids.size} className="text-sm font-medium">
              {t('editorAids.settings.fontSize')}
            </span>
            <Select
              items={FONT_SIZES.map((size) => ({ value: size, label: sizeLabel(size) }))}
              value={settings.fontSize}
              onValueChange={(value) => {
                if (typeof value === 'number' && FONT_SIZES.includes(value)) onChange({ fontSize: value });
              }}
            >
              <SelectTrigger size="sm" aria-labelledby={ids.size} className="w-52" data-slot="font-size">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {FONT_SIZES.map((size) => (
                  <SelectItem key={size} value={size}>
                    {sizeLabel(size)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <SwitchRow
            labelId={ids.wrap}
            hintId={ids.wrapHint}
            label={t('editorAids.settings.lineWrapping')}
            hint={t('editorAids.settings.lineWrappingHint')}
            checked={settings.lineWrapping}
            onChange={(on) => onChange({ lineWrapping: on })}
            slot="line-wrapping"
          />
          <SwitchRow
            labelId={ids.completion}
            hintId={ids.completionHint}
            label={t('editorAids.settings.completion')}
            hint={t('editorAids.settings.completionHint')}
            checked={settings.completion}
            onChange={(on) => onChange({ completion: on })}
            slot="completion"
          />
          {spelling ? <SpellingSettings {...spelling} enabled={settings.spellCheck} onEnabledChange={(on) => onChange({ spellCheck: on })} /> : null}
        </div>
        <DialogFooter showCloseButton closeLabel={t('common:actions.close')} />
      </DialogContent>
    </Dialog>
  );
}

function SwitchRow({
  labelId,
  hintId,
  label,
  hint,
  checked,
  onChange,
  slot,
}: {
  labelId: string;
  hintId: string;
  label: string;
  hint: string;
  checked: boolean;
  onChange(on: boolean): void;
  slot: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={labelId} className="text-sm font-medium">
          {label}
        </span>
        <span id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </span>
      </div>
      <Switch className="mt-0.5" checked={checked} onCheckedChange={(on: boolean) => onChange(on)} aria-labelledby={labelId} aria-describedby={hintId} data-slot={slot} />
    </div>
  );
}
