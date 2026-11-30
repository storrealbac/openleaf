import type { EditorMode } from '@lib/editor';
import { useSyncExternalStore } from 'react';

/*
 * Editor settings (M4e): key bindings, font size, line wrapping, completion; (M4f) whether
 * this device checks spelling (on by default; the language is the project's, see features/spelling);
 * and (M4h) the editing mode, code or visual (code by default; see features/visual).
 *
 * They belong to the device: kept in this browser's localStorage under one key, the
 * same for every project, never written into a project, its document or Google Drive,
 * so a collaborator in the same project keeps their own.
 *
 * - A stored value that is not valid (an older format, a font size of 400, a mode that
 *   does not exist) falls back to the default for that field alone; the rest is kept.
 * - Storage blocked (a private window, a policy): the settings last for this page.
 * - Another tab of the same browser picks up a change at once, without a reload: the
 *   browser fires `storage` in every other tab of the origin when the key changes.
 */

export type KeyBindingsChoice = 'default' | 'vim' | 'emacs';

export interface EditorSettings {
  keyBindings: KeyBindingsChoice;
  /** CSS pixels; one of FONT_SIZES. */
  fontSize: number;
  lineWrapping: boolean;
  /** The completion list (LaTeX commands, and labels, citation keys and files from the project) opens as the user types; when false, only on request (Ctrl+Space). */
  completion: boolean;
  /** Spell check in this browser (M4f). On by default; nothing of it is downloaded until a LaTeX file is open. */
  spellCheck: boolean;
  /** Code (`source`, the default) or visual editing (M4h), for every LaTeX file opened on this device. */
  mode: EditorMode;
}

export const KEY_BINDINGS: readonly KeyBindingsChoice[] = ['default', 'vim', 'emacs'];
export const FONT_SIZES: readonly number[] = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24];
export const EDITOR_MODES: readonly EditorMode[] = ['source', 'visual'];
export const DEFAULT_EDITOR_SETTINGS: EditorSettings = Object.freeze({ keyBindings: 'default', fontSize: 14, lineWrapping: true, completion: true, spellCheck: true, mode: 'source' });

/** The localStorage key. */
export const EDITOR_SETTINGS_KEY = 'editor-settings';

const isMode = (v: unknown): v is EditorMode => typeof v === 'string' && (EDITOR_MODES as readonly string[]).includes(v);
const isKeyBindings = (v: unknown): v is KeyBindingsChoice => typeof v === 'string' && (KEY_BINDINGS as readonly string[]).includes(v);

/** Reads what was stored, field by field: whatever is missing or not valid takes its default. Never throws. */
export function parseEditorSettings(raw: string | null): EditorSettings {
  if (raw === null) return DEFAULT_EDITOR_SETTINGS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_EDITOR_SETTINGS;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_EDITOR_SETTINGS;
  const v = value as Record<string, unknown>;
  const d = DEFAULT_EDITOR_SETTINGS;
  return Object.freeze({
    keyBindings: isKeyBindings(v['keyBindings']) ? v['keyBindings'] : d.keyBindings,
    fontSize: typeof v['fontSize'] === 'number' && FONT_SIZES.includes(v['fontSize']) ? v['fontSize'] : d.fontSize,
    lineWrapping: typeof v['lineWrapping'] === 'boolean' ? v['lineWrapping'] : d.lineWrapping,
    completion: typeof v['completion'] === 'boolean' ? v['completion'] : d.completion,
    spellCheck: typeof v['spellCheck'] === 'boolean' ? v['spellCheck'] : d.spellCheck,
    mode: isMode(v['mode']) ? v['mode'] : d.mode,
  });
}

/** The part of Storage this store uses. */
export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Where `storage` events come from (the window). */
export interface StorageEvents {
  addEventListener(type: 'storage', listener: (e: { key: string | null }) => void): void;
  removeEventListener(type: 'storage', listener: (e: { key: string | null }) => void): void;
}

const same = (a: EditorSettings, b: EditorSettings) =>
  a.keyBindings === b.keyBindings && a.fontSize === b.fontSize && a.lineWrapping === b.lineWrapping && a.completion === b.completion && a.spellCheck === b.spellCheck && a.mode === b.mode;

/**
 * The settings of this device. get() returns the same object while nothing changed
 * (for useSyncExternalStore). Listens to other tabs while someone is subscribed.
 */
export class EditorSettingsStore {
  private current: EditorSettings;
  private readonly listeners = new Set<() => void>();
  private readonly onStorage = (e: { key: string | null }) => {
    // key null: the whole storage was cleared.
    if (e.key === EDITOR_SETTINGS_KEY || e.key === null) this.update(this.read());
  };

  constructor(
    private readonly storage: SettingsStorage | null,
    private readonly events: StorageEvents | null = null,
  ) {
    this.current = this.read();
  }

  get = (): EditorSettings => this.current;

  set(patch: Partial<EditorSettings>): void {
    const next = parseEditorSettings(JSON.stringify({ ...this.current, ...patch }));
    try {
      this.storage?.setItem(EDITOR_SETTINGS_KEY, JSON.stringify({ v: 1, ...next }));
    } catch {
      // Storage blocked or full: the change lasts for this page.
    }
    this.update(next);
  }

  subscribe = (listener: () => void): (() => void) => {
    if (this.listeners.size === 0) this.events?.addEventListener('storage', this.onStorage);
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.events?.removeEventListener('storage', this.onStorage);
    };
  };

  private read(): EditorSettings {
    try {
      return parseEditorSettings(this.storage?.getItem(EDITOR_SETTINGS_KEY) ?? null);
    } catch {
      return DEFAULT_EDITOR_SETTINGS;
    }
  }

  private update(next: EditorSettings): void {
    if (same(next, this.current)) return;
    this.current = next;
    for (const l of [...this.listeners]) l();
  }
}

function browserStorage(): SettingsStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** This browser's settings: the app's one store. */
export const deviceEditorSettings = new EditorSettingsStore(browserStorage(), typeof window === 'undefined' ? null : window);

/** The settings in effect, drawn again when they change here or in another tab. */
export function useEditorSettings(store: EditorSettingsStore): EditorSettings {
  return useSyncExternalStore(store.subscribe, store.get, () => DEFAULT_EDITOR_SETTINGS);
}
