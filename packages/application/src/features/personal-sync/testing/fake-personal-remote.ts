import { PERSONAL_DATA_FORMAT, parsePersonalData, personalDataDocument, personalDataFormat, type PersonalData } from '@core/domain';
import type { AuthPort } from '../../../shared/ports/auth';
import { PersonalAccessError, PersonalDataNewerError, type PersonalRemotePort } from '../personal-remote-port';
import { RemoteAuthError } from '../../../shared/ports/remote-store';
import { DEFAULT_ACCOUNT } from '../../../shared/testing/fake-auth';

export class FakePersonalCloud {
  readonly docs = new Map<string, { json: unknown; revision: number }>();
  readonly declines = new Set<string>();
  private counter = 0;

  writeBehind(account: string, data: PersonalData | unknown): void {
    const json = isPersonalData(data) ? personalDataDocument(data) : data;
    this.docs.set(account.toLowerCase(), { json: JSON.parse(JSON.stringify(json)) as unknown, revision: ++this.counter });
  }

  read(account: string): PersonalData | null {
    const doc = this.docs.get(account.toLowerCase());
    return doc ? parsePersonalData(doc.json) : null;
  }

  nextRevision(): number {
    return ++this.counter;
  }
}

function isPersonalData(v: unknown): v is PersonalData {
  return typeof v === 'object' && v !== null && 'organization' in v && 'words' in v && !('format' in v);
}

export interface FakePersonalRemoteOptions {
  cloud?: FakePersonalCloud;
  auth?: AuthPort;
  account?: string;
  granted?: boolean;
}

export type PersonalRemoteOp = 'request' | 'read' | 'write';

export class FakePersonalRemote implements PersonalRemotePort {
  readonly cloud: FakePersonalCloud;
  readonly calls: { op: PersonalRemoteOp; outcome: string }[] = [];
  asking = false;
  private permission: boolean;
  private readonly auth: AuthPort | null;
  private readonly fixedAccount: string;
  private failures: Error[] = [];
  private requestFailure: Error | null = null;
  private beforeWrite: (() => void) | null = null;

  constructor(options: FakePersonalRemoteOptions = {}) {
    this.cloud = options.cloud ?? new FakePersonalCloud();
    this.auth = options.auth ?? null;
    this.fixedAccount = (options.account ?? DEFAULT_ACCOUNT.email).toLowerCase();
    this.permission = options.granted ?? false;
    this.auth?.onState((s) => {
      if (s.status === 'signed-in') {
        if (this.asking && !this.cloud.declines.has(s.account.email.toLowerCase())) this.permission = true;
      } else if (s.status === 'signed-out') {
        this.permission = false;
      }
    });
  }

  failNext(...errors: Error[]): this {
    this.failures.push(...errors);
    return this;
  }

  failNextRequest(error: Error = new Error('the window could not open')): this {
    this.requestFailure = error;
    return this;
  }

  writeFirstNext(data: PersonalData | unknown): this {
    this.beforeWrite = () => this.cloud.writeBehind(this.account() ?? this.fixedAccount, data);
    return this;
  }

  revoke(): void {
    this.permission = false;
  }

  granted(): boolean {
    return this.permission;
  }

  request(): Promise<'granted' | 'declined' | 'ended'> {
    if (this.requestFailure) {
      const error = this.requestFailure;
      this.requestFailure = null;
      this.calls.push({ op: 'request', outcome: 'failed' });
      return Promise.reject(error);
    }
    const account = this.account();
    if (account === null) {
      this.calls.push({ op: 'request', outcome: 'signed-out' });
      return Promise.reject(new RemoteAuthError('request: not signed in'));
    }
    const declined = this.cloud.declines.has(account);
    if (!declined) this.permission = true;
    this.calls.push({ op: 'request', outcome: declined ? 'declined' : 'granted' });
    return Promise.resolve(declined ? 'declined' : 'granted');
  }

  async read(): Promise<{ data: PersonalData; revision: string } | null> {
    const account = this.ready('read');
    const failure = this.failures.shift();
    if (failure) {
      this.calls.push({ op: 'read', outcome: 'failed' });
      throw failure;
    }
    await Promise.resolve();
    const doc = this.cloud.docs.get(account);
    this.calls.push({ op: 'read', outcome: doc ? 'ok' : 'none' });
    if (!doc) return null;
    if (personalDataFormat(doc.json) > PERSONAL_DATA_FORMAT) throw new PersonalDataNewerError('read: the document was written by a newer version of the app');
    return { data: parsePersonalData(doc.json), revision: String(doc.revision) };
  }

  async write(data: PersonalData, expectedRevision: string | null): Promise<{ saved: boolean; revision: string }> {
    const account = this.ready('write');
    const failure = this.failures.shift();
    if (failure) {
      this.calls.push({ op: 'write', outcome: 'failed' });
      throw failure;
    }
    await Promise.resolve();
    const first = this.beforeWrite;
    this.beforeWrite = null;
    first?.();
    const doc = this.cloud.docs.get(account);
    const current = doc ? String(doc.revision) : null;
    if (current !== expectedRevision) {
      this.calls.push({ op: 'write', outcome: 'moved' });
      return { saved: false, revision: current ?? '' };
    }
    if (doc && personalDataFormat(doc.json) > PERSONAL_DATA_FORMAT) throw new PersonalDataNewerError('write: the document was written by a newer version of the app');
    const revision = this.cloud.nextRevision();
    this.cloud.docs.set(account, { json: JSON.parse(JSON.stringify(personalDataDocument(parsePersonalData(data)))) as unknown, revision });
    this.calls.push({ op: 'write', outcome: 'saved' });
    return { saved: true, revision: String(revision) };
  }

  askAtSignIn(on: boolean): void {
    this.asking = on;
  }

  private account(): string | null {
    if (!this.auth) return this.fixedAccount;
    const s = this.auth.getState();
    return s.status === 'signed-in' ? s.account.email.toLowerCase() : null;
  }

  private ready(op: string): string {
    const account = this.account();
    if (account === null || (this.auth !== null && this.auth.token() === null)) throw new RemoteAuthError(`${op}: not signed in`);
    if (!this.permission) throw new PersonalAccessError(`${op}: the permission for the app's hidden folder was not given`);
    return account;
  }
}
