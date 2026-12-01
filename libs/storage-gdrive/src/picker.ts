/*
 * The part of Google Picker (window.google.picker) the sharing adapter uses, and the loader of its
 * script. Checked against Google's documentation on 2026-11-30:
 * - Scripts: https://apis.google.com/js/api.js, then gapi.load('picker', …).
 *   https://developers.google.com/workspace/drive/picker/guides/web-picker
 *   gapi.load(libraries, { callback, onerror, timeout, ontimeout }):
 *   https://github.com/google/google-api-javascript-client/blob/master/docs/reference.md
 * - PickerBuilder: setAppId ("required for the drive.file scope"; the Cloud project number),
 *   setOAuthToken, setDeveloperKey ("the Browser API key"), addView, setCallback, setMaxItems, build.
 *   https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder
 *   https://developers.google.com/workspace/drive/picker/reference/picker.pickerbuilder.setappid
 * - DocsView(ViewId.DOCS).setFileIds(ids): "Sets the file IDs included in the view"; a file the user
 *   cannot access is left out; not to be combined with setEnableDrives or setParent.
 *   https://developers.google.com/workspace/drive/picker/reference/picker.docsview.setfileids
 * - The callback gets a ResponseObject { action, docs }; Action is PICKED ('picked'), CANCEL ('cancel'),
 *   ERROR ('error'); a DocumentObject's id is `id`.
 *   https://developers.google.com/workspace/drive/picker/reference/picker.responseobject
 *   https://developers.google.com/workspace/drive/picker/reference/picker.action
 *   https://developers.google.com/workspace/drive/picker/reference/picker.documentobject
 * - Picker.setVisible / dispose: the Picker class (used as in Google's sample).
 *   https://developers.google.com/workspace/drive/picker/guides/sample
 */

export interface PickerDocsView {
  setFileIds(fileIds: string): PickerDocsView;
}

export interface PickerResponse {
  action: string;
  docs?: readonly { id?: string }[];
}

export interface PickerInstance {
  setVisible(visible: boolean): void;
  dispose(): void;
}

export interface PickerBuilder {
  setAppId(appId: string): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setMaxItems(max: number): PickerBuilder;
  addView(view: PickerDocsView): PickerBuilder;
  setCallback(callback: (data: PickerResponse) => void): PickerBuilder;
  build(): PickerInstance;
}

/** `window.google.picker`, as far as the adapter uses it. */
export interface GooglePickerApi {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new (viewId?: string) => PickerDocsView;
  ViewId: { DOCS: string };
  /** LOADED is in the library, though the reference does not list it. */
  Action: { PICKED: string; CANCEL: string; ERROR?: string; LOADED?: string };
}

const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';

interface Gapi {
  load(libraries: string, config: { callback: () => void; onerror: () => void; timeout: number; ontimeout: () => void }): void;
}

type PickerGlobal = { gapi?: Gapi; google?: { picker?: GooglePickerApi } };

let scriptPromise: Promise<Gapi> | null = null;

/** Inserts api.js once (again after a failure) and resolves with `window.gapi`. */
function loadGapi(): Promise<Gapi> {
  const g = globalThis as PickerGlobal;
  if (g.gapi) return Promise.resolve(g.gapi);
  scriptPromise ??= new Promise<Gapi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GAPI_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const gapi = (globalThis as PickerGlobal).gapi;
      if (gapi) resolve(gapi);
      else reject(new Error('the Google API loader came without gapi'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('the Google API loader did not load'));
    };
    document.head.append(script);
  }).catch((error: unknown) => {
    scriptPromise = null;
    throw error;
  });
  return scriptPromise;
}

/**
 * The default `loadPicker`: Google's loader script, then the picker library. Rejects when either
 * cannot load within `timeoutMs` (a blocker, no network, a refused third-party script).
 */
export async function loadGooglePicker(timeoutMs: number): Promise<GooglePickerApi> {
  const existing = (globalThis as PickerGlobal).google?.picker;
  if (existing) return existing;
  const gapi = await loadGapi();
  await new Promise<void>((resolve, reject) => {
    gapi.load('picker', {
      callback: resolve,
      onerror: () => reject(new Error('the picker library did not load')),
      timeout: timeoutMs,
      ontimeout: () => reject(new Error('the picker library took too long to load')),
    });
  });
  const picker = (globalThis as PickerGlobal).google?.picker;
  if (!picker) throw new Error('the picker library loaded without google.picker');
  return picker;
}
