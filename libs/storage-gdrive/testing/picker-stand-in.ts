import type { GooglePickerApi, PickerBuilder, PickerDocsView, PickerInstance, PickerResponse } from '../src/picker';

export type PickerOutcome = 'grant' | 'cancel' | 'unavailable' | 'error' | 'silent' | 'never-loaded' | 'blocked' | 'throw';

export type PickerApprove = (token: string, fileId: string) => 'granted' | 'no-access' | 'bad-token' | Promise<'granted' | 'no-access' | 'bad-token'>;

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
    async load(): Promise<GooglePickerApi> {
      loads++;
      current = outcomes.shift() ?? 'grant';
      if (current === 'unavailable') throw new Error('the picker script did not load');
      return api;
    },
    next(outcome: PickerOutcome): void {
      outcomes.push(outcome);
    },
    cancelOpen(): void {
      answerOpen?.({ action: ACTION.CANCEL });
    },
    loads: (): number => loads,
    pickers,
  };
}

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
