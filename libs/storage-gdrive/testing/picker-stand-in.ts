/*
 * A stand-in for Google Picker (window.google.picker), for tests and for the end-to-end build: pass
 * `standIn.load` as createDriveSharing's `loadPicker`. It draws nothing and never touches Google.
 *
 * What the next picker does is scripted per call (`next(outcome)`, default 'grant'):
 * - 'grant': the user picks the one file the view shows. The approval goes to the Drive simulator
 *   with the token the adapter gave setOAuthToken, exactly as the real Picker grants the file to the
 *   app for the account that token belongs to. When the account cannot access the file, the real view
 *   is empty and the user can only close it: the stand-in answers 'cancel'.
 * - 'cancel': the user closes it.
 * - 'unavailable': the script does not load (loadPicker rejects).
 * - 'error': it loads, then reports google.picker.Action.ERROR.
 * - 'silent': it loads, says 'loaded', then nothing until the test closes it (`cancelOpen`): the user leaves it open.
 * - 'never-loaded': it shows and tells the page something Google does not document, but never 'loaded', and never answers.
 * - 'blocked': it shows, but never says 'loaded' and never answers. Measured on the published site on
 *   2026-11-30, in Brave with Shields on (third-party cookies blocked): Google's frame showed its own
 *   "Sign in to your Google Account" page and sent the page nothing in 60 s.
 * - 'throw': build() throws, as the real builder does when it cannot start.
 *
 * Like Google's, the stand-in first answers { action: 'loaded' } (google.picker.Action.LOADED exists in
 * the library, though the reference does not list it; a working Picker sent it 0.64 s after opening in
 * the same measurement), so the adapter is tested against it. Everything settles on microtasks, so
 * fake timers do not stall it.
 */
import type { GooglePickerApi, PickerBuilder, PickerDocsView, PickerInstance, PickerResponse } from '../src/picker';

export type PickerOutcome = 'grant' | 'cancel' | 'unavailable' | 'error' | 'silent' | 'never-loaded' | 'blocked' | 'throw';

/** How the stand-in approves a file: the simulator's approveWithToken, in process or over HTTP. */
export type PickerApprove = (token: string, fileId: string) => 'granted' | 'no-access' | 'bad-token' | Promise<'granted' | 'no-access' | 'bad-token'>;

/** What one built picker was given, for assertions. */
export interface PickerRecord {
  appId: string | null;
  developerKey: string | null;
  token: string | null;
  fileIds: string | null;
  viewId: string | null;
  visible: boolean;
  disposed: boolean;
}

const ACTION = { PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error' } as const;

export function pickerStandIn(approve: PickerApprove) {
  const outcomes: PickerOutcome[] = [];
  const pickers: PickerRecord[] = [];
  let loads = 0;
  let current: PickerOutcome = 'grant';
  /** Answers the last picker that was left open ('silent'). */
  let answerOpen: ((data: PickerResponse) => void) | null = null;

  class DocsView implements PickerDocsView {
    readonly viewId: string | null;
    fileIds: string | null = null;
    constructor(viewId?: string) {
      this.viewId = viewId ?? null;
    }
    setFileIds(ids: string): this {
      this.fileIds = ids;
      return this;
    }
  }

  class Builder implements PickerBuilder {
    private readonly rec: PickerRecord = { appId: null, developerKey: null, token: null, fileIds: null, viewId: null, visible: false, disposed: false };
    private callback: ((data: PickerResponse) => void) | null = null;
    private readonly outcome = current;
    setAppId(id: string): this {
      this.rec.appId = id;
      return this;
    }
    setOAuthToken(token: string): this {
      this.rec.token = token;
      return this;
    }
    setDeveloperKey(key: string): this {
      this.rec.developerKey = key;
      return this;
    }
    setMaxItems(): this {
      return this;
    }
    setTitle(): this {
      return this;
    }
    addView(view: PickerDocsView): this {
      const v = view as DocsView;
      this.rec.fileIds = v.fileIds;
      this.rec.viewId = v.viewId;
      return this;
    }
    setCallback(cb: (data: PickerResponse) => void): this {
      this.callback = cb;
      return this;
    }
    build(): PickerInstance {
      if (this.outcome === 'throw') throw new Error('picker could not start');
      const rec = this.rec;
      const cb = this.callback;
      const outcome = this.outcome;
      pickers.push(rec);
      const answer = (data: PickerResponse) => {
        if (!rec.disposed) cb?.(data);
      };
      return {
        setVisible(on: boolean) {
          const was = rec.visible;
          rec.visible = on;
          if (!on || was) return;
          void Promise.resolve().then(async () => {
            if (outcome === 'blocked') return;
            if (outcome === 'never-loaded') return answer({ action: 'viewUpdated' });
            answer({ action: 'loaded' });
            if (outcome === 'silent') {
              answerOpen = answer;
              return;
            }
            if (outcome === 'cancel') return answer({ action: ACTION.CANCEL });
            if (outcome === 'error') return answer({ action: ACTION.ERROR });
            const id = rec.fileIds ?? '';
            const result = rec.token === null || id === '' || id.includes(',') ? 'no-access' : await approve(rec.token, id);
            if (result === 'granted') answer({ action: ACTION.PICKED, docs: [{ id }] });
            else answer({ action: ACTION.CANCEL });
          });
        },
        dispose() {
          rec.disposed = true;
          rec.visible = false;
        },
      };
    }
  }

  const api: GooglePickerApi = { PickerBuilder: Builder, DocsView, ViewId: { DOCS: 'all' }, Action: ACTION };

  return {
    /** Pass as createDriveSharing's loadPicker. */
    async load(): Promise<GooglePickerApi> {
      loads++;
      current = outcomes.shift() ?? 'grant';
      if (current === 'unavailable') throw new Error('the picker script did not load');
      return api;
    },
    /** What the next picker does. */
    next(outcome: PickerOutcome): void {
      outcomes.push(outcome);
    },
    /** The user closes the picker left open ('silent'). */
    cancelOpen(): void {
      answerOpen?.({ action: ACTION.CANCEL });
    },
    loads: (): number => loads,
    pickers,
  };
}

/** A Picker stand-in that approves through the Drive simulator's HTTP control endpoint (end-to-end runs). */
export function httpPickerStandIn(simulatorOrigin: string) {
  return pickerStandIn(async (token, fileId) => {
    const res = await fetch(`${simulatorOrigin.replace(/\/+$/, '')}/__sim/picker/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, fileId }),
    });
    if (!res.ok) return 'no-access';
    const body = (await res.json()) as { result?: unknown };
    return body.result === 'granted' || body.result === 'bad-token' ? body.result : 'no-access';
  });
}
