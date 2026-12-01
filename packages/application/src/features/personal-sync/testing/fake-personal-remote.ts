import { PERSONAL_DATA_FORMAT, parsePersonalData, personalDataDocument, personalDataFormat, type PersonalData } from '@core/domain';
import type { AuthPort } from '../../../shared/ports/auth';
import { PersonalAccessError, PersonalDataNewerError, type PersonalRemotePort } from '../personal-remote-port';
import { RemoteAuthError } from '../../../shared/ports/remote-store';
import { DEFAULT_ACCOUNT } from '../../../shared/testing/fake-auth';

/*
 * PersonalRemotePort in memory (M4g, Task 6). A FakePersonalCloud is Google's
 * side: one document per account (stored as the JSON the adapter would write,
 * so tests may plant anything), each with a revision that moves on every
 * write, and the accounts that decline the permission. Each FakePersonalRemote
 * is one browser on that cloud. It passes personalRemoteContract, like the real
 * adapter (libs/storage-gdrive).
 *
 * The account: the one `auth` says is signed in (none: read and write reject
 * with RemoteAuthError), or `account` when no auth is given. The permission:
 * request() grants it unless the account declines; with an auth, a sign-in
 * while askAtSignIn(true) grants it too (as the real adapter asks for it with
 * the sign-in), and a sign-out takes it away. Without the permission, read and
 * write reject with PersonalAccessError and are not counted as requests.
 */
export class FakePersonalCloud {
  /** The stored document of each account (lower-case email): JSON-like data and its revision. */
  readonly docs = new Map<string, { json: unknown; revision: number }>();
  /** Accounts (lower-case email) whose user declines the permission. */
  readonly declines = new Set<string>();
  private counter = 0;

  /** Another device of the same account writes this (the revision moves). */
  writeBehind(account: string, data: PersonalData | unknown): void {
    const json = isPersonalData(data) ? personalDataDocument(data) : data;
    this.docs.set(account.toLowerCase(), { json: JSON.parse(JSON.stringify(json)) as unknown, revision: ++this.counter });
  }

  /** What the account's document says, read as the app reads it; null when there is none. */
  read(account: string): PersonalData | null {
    const doc = this.docs.get(account.toLowerCase());
    return doc ? parsePersonalData(doc.json) : null;
  }

  /** @internal */
  nextRevision(): number {
    return ++this.counter;
  }
}

function isPersonalData(v: unknown): v is PersonalData {
  return typeof v === 'object' && v !== null && 'organization' in v && 'words' in v && !('format' in v);
}

export interface FakePersonalRemoteOptions {
  cloud?: FakePersonalCloud;
  /** Whose document this browser reads; when given, its signed-in account. */
  auth?: AuthPort;
  /** The account when no `auth` is given. Default DEFAULT_ACCOUNT's. */
  account?: string;
  /** The permission is already given. Default false. */
  granted?: boolean;
}

export type PersonalRemoteOp = 'request' | 'read' | 'write';

export class FakePersonalRemote implements PersonalRemotePort {
  readonly cloud: FakePersonalCloud;
  /** Every call that reached the cloud (request, read, write), in order, with the outcome. */
  readonly calls: { op: PersonalRemoteOp; outcome: string }[] = [];
  /** askAtSignIn's last value. */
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

  // --- scripting ---

  /** The next read or write rejects with `error` (each call takes one). */
  failNext(...errors: Error[]): this {
    this.failures.push(...errors);
    return this;
  }

  /** The next request() rejects with `error` (the window could not open). */
  failNextRequest(error: Error = new Error('the window could not open')): this {
    this.requestFailure = error;
    return this;
  }

  /** "Someone wrote first": right before the next write, another device writes `data` (the revision moves). */
  writeFirstNext(data: PersonalData | unknown): this {
    this.beforeWrite = () => this.cloud.writeBehind(this.account() ?? this.fixedAccount, data);
    return this;
  }

  /** The permission taken back (in the Google account's settings). */
  revoke(): void {
    this.permission = false;
  }

  // --- the port ---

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

  // --- internals ---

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
