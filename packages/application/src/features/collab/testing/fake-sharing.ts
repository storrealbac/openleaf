import type { Account } from '../../../shared/ports/auth';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError } from '../../../shared/ports/remote-store';
import { SharingDeniedError, SharingUnavailableError, type SharePerson, type ShareRole, type SharingPort } from '../sharing-port';
import { DEFAULT_ACCOUNT } from '../../../shared/testing/fake-auth';

/** How a sharing call fails. 'denied' applies to invite, setRole and remove only. */
export type SharingFailure = 'auth' | 'network' | 'not-found' | 'denied';

/** What the provider's file chooser does when requestAccess opens it. 'hold': it stays open until the request's signal aborts. */
export type ChooserOutcome = 'grant' | 'cancel' | 'unavailable' | 'hold';

export type SharingOp = 'people' | 'invite' | 'setRole' | 'remove' | 'requestAccess';

/** One call as the fake answered it. */
export interface SharingCall {
  op: SharingOp;
  remoteId: string;
  email?: string;
  personId?: string;
  role?: ShareRole;
  outcome: 'ok' | 'cancelled' | 'unavailable' | SharingFailure;
}

/** A person to script into a file. */
export interface ScriptedPerson { email: string | null; name?: string | null; role: SharePerson['role'] }

export interface FakeSharingOptions {
  /** This account. Default DEFAULT_ACCOUNT (ada@example.test). */
  account?: Account;
  /**
   * true (the default): a remote id the fake does not know is a file this
   * account owns, shared with nobody, so a test can share any file it linked
   * without scripting it first. false: an unknown id answers as not found.
   */
  autoOwn?: boolean;
  /** Called when the chooser grants access to a file, e.g. to make it readable in a MemoryRemoteStore. */
  onGrant?: (remoteId: string) => void;
}

const errorFor: Record<Exclude<SharingFailure, 'denied'>, (op: SharingOp) => Error> = {
  auth: (op) => new RemoteAuthError(`${op}: not signed in, or the token was rejected`),
  network: (op) => new RemoteNetworkError(`${op}: the network request failed`),
  'not-found': (op) => new RemoteNotFoundError(`${op}: the file does not exist or access was removed`),
};

interface SharedFile {
  people: SharePerson[];
  /** Set by setCanShare; null: decided by this account's role. */
  canShare: boolean | null;
}

const sameEmail = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/**
 * SharingPort in memory, with Drive's rules as the core relies on them: the
 * owner cannot be removed or made an editor or viewer; only an owner or an
 * editor may change who a file is shared with (else SharingDeniedError);
 * inviting someone already listed changes their role; every answer is a copy.
 * Settles on microtasks only.
 *
 * Scripting:
 * - `addFile(remoteId, { owner?, people?, canShare? })`, `setPeople(remoteId, people)`,
 *   `setCanShare(remoteId, canShare)`: a scripted list of people per file
 *   (this account is whichever entry has its email);
 * - `nextChooser(outcome, times?)`: what the next file choosers do (default: grant);
 * - `failWith(kind)` until `failWith(null)`, `failNext(kind, times?)`;
 * Inspection: `calls`, `choosersOpened`, `granted` (remote ids, in order),
 * `peopleOf(remoteId)`.
 */
export class FakeSharing implements SharingPort {
  readonly calls: SharingCall[] = [];
  readonly granted: string[] = [];
  choosersOpened = 0;

  private readonly files = new Map<string, SharedFile>();
  private readonly account: Account;
  private readonly autoOwn: boolean;
  private readonly onGrant: ((remoteId: string) => void) | undefined;
  private readonly choosers: ChooserOutcome[] = [];
  private failure: SharingFailure | null = null;
  private readonly oneShot: SharingFailure[] = [];
  private counter = 0;

  constructor(options: FakeSharingOptions = {}) {
    this.account = options.account ?? DEFAULT_ACCOUNT;
    this.autoOwn = options.autoOwn ?? true;
    this.onGrant = options.onGrant;
  }

  // --- SharingPort ---

  people(remoteId: string): Promise<SharePerson[]> {
    return this.call({ op: 'people', remoteId }, () => this.file(remoteId, 'people').people.map((p) => ({ ...p })));
  }

  invite(remoteId: string, email: string, role: ShareRole): Promise<SharePerson> {
    return this.call({ op: 'invite', remoteId, email, role }, () => {
      const f = this.changeable(remoteId, 'invite');
      const existing = f.people.find((p) => sameEmail(p.email, email));
      if (existing) {
        if (existing.role === 'owner') throw new SharingDeniedError('invite: the owner already has every right');
        existing.role = role;
        return { ...existing };
      }
      const person: SharePerson = { id: this.newId(), email, name: null, role };
      f.people.push(person);
      return { ...person };
    });
  }

  setRole(remoteId: string, personId: string, role: ShareRole): Promise<SharePerson> {
    return this.call({ op: 'setRole', remoteId, personId, role }, () => {
      const person = this.person(this.changeable(remoteId, 'setRole'), personId, 'setRole');
      if (person.role === 'owner') throw new SharingDeniedError("setRole: the owner's role cannot be changed");
      person.role = role;
      return { ...person };
    });
  }

  remove(remoteId: string, personId: string): Promise<void> {
    return this.call({ op: 'remove', remoteId, personId }, () => {
      const f = this.changeable(remoteId, 'remove');
      const person = this.person(f, personId, 'remove');
      if (person.role === 'owner') throw new SharingDeniedError('remove: the owner cannot be removed');
      f.people = f.people.filter((p) => p !== person);
    });
  }

  async requestAccess(remoteId: string, signal?: AbortSignal): Promise<'granted' | 'cancelled'> {
    await Promise.resolve();
    const failure = this.nextFailure();
    if (failure && failure !== 'denied') {
      this.calls.push({ op: 'requestAccess', remoteId, outcome: failure });
      throw errorFor[failure]('requestAccess');
    }
    const outcome = this.choosers.shift() ?? 'grant';
    if (outcome === 'unavailable') {
      this.calls.push({ op: 'requestAccess', remoteId, outcome: 'unavailable' });
      throw new SharingUnavailableError('requestAccess: the file chooser could not load');
    }
    this.choosersOpened++;
    if (outcome === 'hold' && signal?.aborted !== true) await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
    if (outcome === 'cancel' || outcome === 'hold' || signal?.aborted === true) {
      this.calls.push({ op: 'requestAccess', remoteId, outcome: 'cancelled' });
      return 'cancelled';
    }
    this.calls.push({ op: 'requestAccess', remoteId, outcome: 'ok' });
    this.granted.push(remoteId);
    this.onGrant?.(remoteId);
    return 'granted';
  }

  // --- scripting ---

  /**
   * Scripts a file: its owner (default this account) and the other people on it.
   * Returns the people as stored, with their ids.
   */
  addFile(remoteId: string, script: { owner?: { email: string; name?: string | null }; people?: readonly ScriptedPerson[]; canShare?: boolean } = {}): SharePerson[] {
    const owner = script.owner ?? this.account;
    const people: SharePerson[] = [{ id: this.newId(), email: owner.email, name: owner.name ?? null, role: 'owner' }];
    for (const p of script.people ?? []) people.push({ id: this.newId(), email: p.email, name: p.name ?? null, role: p.role });
    this.files.set(remoteId, { people, canShare: script.canShare ?? null });
    return people.map((p) => ({ ...p }));
  }

  /** Replaces the people of a file (ids included), as if changed in Drive. */
  setPeople(remoteId: string, people: readonly SharePerson[]): void {
    const f = this.files.get(remoteId);
    if (f) f.people = people.map((p) => ({ ...p }));
    else this.files.set(remoteId, { people: people.map((p) => ({ ...p })), canShare: null });
  }

  /** Overrides whether this account may change the sharing of a file (null: by its role). */
  setCanShare(remoteId: string, canShare: boolean | null): void {
    const f = this.files.get(remoteId) ?? this.ownNew(remoteId);
    f.canShare = canShare;
  }

  /** The people of a file as stored now (copies), or null for an unknown file. */
  peopleOf(remoteId: string): SharePerson[] | null {
    return this.files.get(remoteId)?.people.map((p) => ({ ...p })) ?? null;
  }

  /** What the next `times` file choosers do. After the queue: grant. */
  nextChooser(outcome: ChooserOutcome, times = 1): this {
    for (let i = 0; i < times; i++) this.choosers.push(outcome);
    return this;
  }

  /** Every later call fails until failWith(null). */
  failWith(failure: SharingFailure | null): this {
    this.failure = failure;
    return this;
  }

  /** The next `times` calls fail (before any failWith takes effect). */
  failNext(failure: SharingFailure, times = 1): this {
    for (let i = 0; i < times; i++) this.oneShot.push(failure);
    return this;
  }

  // --- internals ---

  private async call<T>(record: Omit<SharingCall, 'outcome'>, op: () => T): Promise<T> {
    await Promise.resolve();
    const failure = this.nextFailure();
    if (failure === 'denied' && record.op !== 'people') {
      this.calls.push({ ...record, outcome: 'denied' });
      throw new SharingDeniedError(`${record.op}: this account may not change who the file is shared with`);
    }
    if (failure && failure !== 'denied') {
      this.calls.push({ ...record, outcome: failure });
      throw errorFor[failure](record.op);
    }
    try {
      const result = op();
      this.calls.push({ ...record, outcome: 'ok' });
      return result;
    } catch (error) {
      if (error instanceof SharingDeniedError) this.calls.push({ ...record, outcome: 'denied' });
      else if (error instanceof RemoteNotFoundError) this.calls.push({ ...record, outcome: 'not-found' });
      throw error;
    }
  }

  private nextFailure(): SharingFailure | null {
    return this.oneShot.shift() ?? this.failure;
  }

  private file(remoteId: string, op: SharingOp): SharedFile {
    const f = this.files.get(remoteId);
    if (f) return f;
    if (!this.autoOwn) throw errorFor['not-found'](op);
    return this.ownNew(remoteId);
  }

  private ownNew(remoteId: string): SharedFile {
    const f: SharedFile = { people: [{ id: this.newId(), email: this.account.email, name: this.account.name, role: 'owner' }], canShare: null };
    this.files.set(remoteId, f);
    return f;
  }

  /** The file, if this account may change its sharing; else SharingDeniedError. */
  private changeable(remoteId: string, op: SharingOp): SharedFile {
    const f = this.file(remoteId, op);
    const mine = f.people.find((p) => sameEmail(p.email, this.account.email));
    const allowed = f.canShare ?? (mine !== undefined && (mine.role === 'owner' || mine.role === 'editor'));
    if (!allowed) throw new SharingDeniedError(`${op}: this account may not change who the file is shared with`);
    return f;
  }

  private person(f: SharedFile, personId: string, op: SharingOp): SharePerson {
    const p = f.people.find((x) => x.id === personId);
    if (!p) throw new RemoteNotFoundError(`${op}: no person ${personId} on this file`);
    return p;
  }

  private newId(): string {
    return `person-${++this.counter}`;
  }
}
