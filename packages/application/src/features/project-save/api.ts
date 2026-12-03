export type SaveState =
  | { status: 'saved' }
  | { status: 'unsaved' }
  | { status: 'saving' }
  | { status: 'error'; reason: 'storage-full' | 'other'; message: string };

export { AUTOSAVE_DEBOUNCE_MS, SessionSave } from './session-save';
