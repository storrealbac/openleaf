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

export interface GooglePickerApi {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new (viewId?: string) => PickerDocsView;
  ViewId: { DOCS: string };
  Action: { PICKED: string; CANCEL: string; ERROR?: string; LOADED?: string };
}

const GAPI_SCRIPT_URL = 'https://apis.google.com/js/api.js';

interface Gapi {
  load(libraries: string, config: { callback: () => void; onerror: () => void; timeout: number; ontimeout: () => void }): void;
}

type PickerGlobal = { gapi?: Gapi; google?: { picker?: GooglePickerApi } };

let scriptPromise: Promise<Gapi> | null = null;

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
