import { mergeAccess, presenceColor, toBase64url, type ProjectAccess } from '@core/domain';
import type { CollabState } from './api';
import { CollabSession } from './collab';
import type { CollabTransportPort } from './collab-transport-port';
import type { SharePerson, ShareRole, SharingPort } from './sharing-port';
import type { SyncState } from '../drive-sync/api';
import type { ChatDocument } from '../chat/chat-document-port';
import type { AuthPort } from '../../shared/ports/auth';
import type { CryptoPort } from '../../shared/ports/crypto';
import type { ProjectDocument } from '../../shared/ports/project-document';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError, RemoteQuotaError } from '../../shared/ports/remote-store';
import type { ProjectRole } from '../../shared/roles';
import { settledWithin } from '../../shared/settled-within';

export const CLOSE_ANSWER_MS = 5_000;

const COLLAB_OFF: CollabState = { status: 'off' };

const sameEmail = (a: string | null, b: string | null): boolean => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

function newRoom(ports: { readonly crypto: CryptoPort }): { roomId: string; roomKey: string } {
  return { roomId: toBase64url(ports.crypto.randomBytes(24)), roomKey: toBase64url(ports.crypto.randomBytes(32)) };
}

function syncFailure(state: SyncState): Error | null {
  switch (state.status) {
    case 'needs-sign-in':
      return new RemoteAuthError('sign in to save the change to Google Drive');
    case 'offline':
      return new RemoteNetworkError('the change could not reach Google Drive');
    case 'error':
      if (state.reason === 'remote-gone') return new RemoteNotFoundError(state.message);
      if (state.reason === 'remote-full') return new RemoteQuotaError(state.message);
      return new Error(state.message);
    default:
      return null;
  }
}

export interface SharingSync {
  getAccess(): ProjectAccess | null;
  getLink(): { readonly remoteId: string } | null;
  getState(): SyncState;
  getCanEdit(): boolean | null;
  hasRead(): boolean;
  setAccess(access: ProjectAccess): Promise<void>;
  refreshAccess(urgent?: boolean): Promise<void>;
  recordSaved(revision: string, fingerprint: string): unknown;
  setStandby(on: boolean): void;
}

export interface SharingHost {
  readonly document: ProjectDocument;
  readonly chat: ChatDocument;
  readonly crypto: CryptoPort;
  readonly transport: CollabTransportPort;
  readonly sharing: SharingPort;
  readonly auth: AuthPort;
  readonly sync: SharingSync;
  now(): number;
  role(): ProjectRole;
  hasBlob(hash: string): boolean;
  blob(hash: string): Uint8Array | undefined;
  blobArrived(hash: string, bytes: Uint8Array): void;
  remoteApplied(): void;
  roleChanged(): void;
  markDirty(): void;
  saveDirty(): boolean;
  save(): Promise<void>;
  storeAccess(): Promise<void>;
  closed(): boolean;
  assertOpen(): void;
}

export class SessionSharing {
  private readonly live: CollabSession | null = null;
  private deviceKey: Uint8Array | null = null;
  private readSeen = false;
  private registering = false;
  private cryptoMissing = false;
  private lastCanSave: boolean | null = null;
  private collabState: CollabState = COLLAB_OFF;
  private readonly collabListeners = new Set<(s: CollabState) => void>();
  private authOff: (() => void) | null = null;
  private readonly takingRights = new Set<Promise<void>>();

  constructor(private readonly host: SharingHost) {
    if (host.transport.relayCount === 0) return;
    this.live = new CollabSession({
      document: host.document,
      chat: host.chat,
      crypto: host.crypto,
      transport: host.transport,
      now: () => host.now(),
      role: () => host.role(),
      canSave: () => this.canSave(),
      hasBlob: (hash) => host.hasBlob(hash),
      blob: (hash) => host.blob(hash),
      addBlob: (hash, bytes) => host.blobArrived(hash, bytes),
      peerSaved: (revision, fp) => {
        if (host.role() === 'editor') host.sync.recordSaved(revision, fp);
      },
      rereadAccess: (urgent) => host.sync.refreshAccess(urgent),
      changed: () => this.changed(),
      applied: () => host.remoteApplied(),
    });
    this.authOff = host.auth.onState(() => {
      this.noteCanSave();
      this.changed();
    });
  }

  start(): void {
    if (!this.live) return;
    this.host.crypto.deviceKey().then(
      (key) => {
        if (this.host.closed()) return;
        this.deviceKey = key;
        this.live?.setDeviceKey(key);
        this.maybeJoin();
      },
      () => {
        this.cryptoMissing = true;
        this.changed();
      },
    );
    this.changed();
  }

  isTakingRights(): boolean {
    return this.takingRights.size > 0;
  }

  rightsAnswered(ms: number): Promise<void> | null {
    return this.takingRights.size > 0 ? settledWithin(Promise.all(this.takingRights), ms) : null;
  }

  offerBlob(hash: string): void {
    this.live?.offerBlob(hash);
  }

  applyHeld(): void {
    this.live?.applyHeld();
  }

  detach(): void {
    this.authOff?.();
    this.authOff = null;
    this.collabListeners.clear();
  }

  leaveRoom(): Promise<void> | undefined {
    return this.live?.close(this.host.sync.getAccess()).catch(() => {});
  }

  getState(): CollabState {
    return this.collabState;
  }

  onState(listener: (s: CollabState) => void): () => void {
    this.collabListeners.add(listener);
    return () => {
      this.collabListeners.delete(listener);
    };
  }

  isShared(): boolean {
    return this.host.sync.getAccess() !== null;
  }

  async enableSharing(): Promise<void> {
    this.host.assertOpen();
    const link = this.host.sync.getLink();
    if (!link) throw new Error('save the project to Google Drive before sharing it');
    if (this.host.role() === 'viewer') throw new Error('a viewer cannot turn sharing on');
    if (this.host.sync.getAccess()) return;
    const email = this.accountEmail();
    if (email === null) throw new RemoteAuthError('sign in before sharing');
    const key = this.deviceKey ?? (await this.host.crypto.deviceKey());
    this.host.assertOpen();
    if (this.host.sync.getAccess()) return;
    this.deviceKey ??= key;
    this.live?.setDeviceKey(key);
    const access: ProjectAccess = {
      ...newRoom(this.host),
      epoch: 1,
      editors: [{ publicKey: toBase64url(key), email, addedAt: this.host.now() }],
      removed: [],
    };
    await this.changeAccess(access);
  }

  async people(): Promise<SharePerson[]> {
    return this.host.sharing.people(this.remoteId());
  }

  async invite(email: string, role: ShareRole): Promise<SharePerson> {
    this.host.assertOpen();
    const remoteId = this.remoteId();
    if (!this.host.sync.getAccess()) await this.enableSharing();
    return this.host.sharing.invite(remoteId, email, role);
  }

  async setPersonRole(personId: string, role: ShareRole): Promise<SharePerson> {
    this.host.assertOpen();
    const asked = this.host.sharing.setRole(this.remoteId(), personId, role);
    return role === 'viewer' ? this.takeRights(asked, (person) => person.email) : asked;
  }

  async removePerson(personId: string): Promise<void> {
    this.host.assertOpen();
    const remoteId = this.remoteId();
    const removal = async (): Promise<string | null> => {
      const person = (await this.host.sharing.people(remoteId)).find((p) => p.id === personId) ?? null;
      await this.host.sharing.remove(remoteId, personId);
      return person?.email ?? null;
    };
    await this.takeRights(removal(), (email) => email);
  }

  private async takeRights<T>(asked: Promise<T>, email: (answer: T) => string | null): Promise<T> {
    let written: Promise<void> = Promise.resolve();
    const answered = asked.then(async (answer) => {
      written = this.rotate(email(answer));
      written.catch(() => {});
      if (this.host.closed()) await this.host.storeAccess();
      else if (this.host.saveDirty()) this.host.save().catch(() => {});
      else void this.host.storeAccess();
      return answer;
    });
    const settled = answered.then(
      () => {},
      () => {},
    );
    this.takingRights.add(settled);
    try {
      const answer = await answered;
      await written;
      return answer;
    } finally {
      this.takingRights.delete(settled);
    }
  }

  private remoteId(): string {
    const link = this.host.sync.getLink();
    if (!link) throw new Error('the project is not saved to Google Drive');
    return link.remoteId;
  }

  private accountEmail(): string | null {
    const s = this.host.auth.getState();
    return s.status === 'signed-in' || s.status === 'expired' ? s.account.email : null;
  }

  private async rotate(email: string | null): Promise<void> {
    const access = this.host.sync.getAccess();
    if (!access) return;
    const now = this.host.now();
    const removed = access.editors.filter((e) => sameEmail(e.email, email)).map((e) => ({ publicKey: e.publicKey, at: Math.max(now, e.addedAt + 1) }));
    const next = mergeAccess(access, { ...newRoom(this.host), epoch: access.epoch + 1, editors: [], removed });
    await this.writeAccess(next);
  }

  private changeAccess(access: ProjectAccess): Promise<void> {
    this.host.markDirty();
    return this.writeAccess(access);
  }

  private async writeAccess(access: ProjectAccess): Promise<void> {
    const written = this.host.sync.setAccess(access);
    this.notePending();
    await written;
    this.changed();
    const failure = syncFailure(this.host.sync.getState());
    if (failure) throw failure;
    this.maybeJoin();
  }

  private canSave(): boolean {
    return this.host.role() === 'editor' && this.host.auth.token() !== null && this.host.sync.getState().status !== 'needs-sign-in';
  }

  private maybeJoin(): void {
    const collab = this.live;
    const access = this.host.sync.getAccess();
    if (!collab || this.host.closed() || collab.isLost() || !access || !this.host.sync.hasRead() || !this.deviceKey) return;
    if (this.host.sync.getCanEdit() === null) return;
    if (this.host.role() === 'editor') this.register(access, this.deviceKey);
    if (!collab.isJoined()) {
      const s = this.host.auth.getState();
      const name = 'account' in s ? (s.account.name ?? s.account.email) : 'Anonymous';
      this.host.document.presence.setUser({ name, color: presenceColor('account' in s ? s.account.email : collab.sessionId) });
      collab.join(access);
    }
    this.changed();
  }

  listedEmail(): string | null {
    const access = this.host.sync.getAccess();
    if (!access || !this.deviceKey) return null;
    const publicKey = toBase64url(this.deviceKey);
    return access.editors.find((e) => e.publicKey === publicKey)?.email ?? null;
  }

  private register(access: ProjectAccess, key: Uint8Array): void {
    const publicKey = toBase64url(key);
    if (this.registering || access.editors.some((e) => e.publicKey === publicKey)) return;
    const email = this.accountEmail();
    if (email === null) return;
    this.registering = true;
    const next = mergeAccess(access, { ...access, editors: [{ publicKey, email, addedAt: this.host.now() }], removed: [] });
    this.host.markDirty();
    void this.host.sync
      .setAccess(next)
      .catch(() => {})
      .finally(() => {
        this.registering = false;
      });
  }

  accessChanged(access: ProjectAccess | null, ownRoom = false): void {
    if (!this.live || this.host.closed()) return;
    if (!access || !this.host.sync.hasRead()) {
      void this.live.leave();
      return;
    }
    const rotating = ownRoom && this.live.isJoined() && this.live.roomId() !== access.roomId;
    if (rotating) this.notePending();
    else this.live.setAccess(access);
    if (this.deviceKey && this.host.role() === 'editor') this.register(access, this.deviceKey);
    if (!this.live.isJoined()) this.maybeJoin();
  }

  moveIfRotated(inDrive: ProjectAccess): Promise<void> | null {
    const collab = this.live;
    const epoch = collab?.epoch() ?? null;
    if (!collab || this.host.closed() || epoch === null || collab.roomId() === inDrive.roomId) return null;
    const access = this.host.sync.getAccess();
    const sameRoom = access !== null && access.roomId === inDrive.roomId;
    if (inDrive.epoch < epoch || (inDrive.epoch === epoch && !sameRoom)) return null;
    const move = collab.moveTo(sameRoom ? access : inDrive);
    this.notePending();
    return move;
  }

  uploaded(revision: string, fp: string, access: ProjectAccess | null): void {
    const collab = this.live;
    if (!collab) return;
    const move = access ? this.moveIfRotated(access) : null;
    if (!move) {
      collab.saved(revision, fp);
      return;
    }
    void move.then(
      () => collab.saved(revision, fp),
      () => {},
    );
  }

  private notePending(): void {
    this.live?.setPending(syncFailure(this.host.sync.getState()) ? null : this.host.sync.getAccess());
  }

  syncChanged(s: SyncState): void {
    if (this.host.closed()) return;
    this.notePending();
    if (!this.host.sync.hasRead()) this.readSeen = false;
    else if (!this.readSeen && s.status !== 'syncing' && this.host.sync.getCanEdit() !== null) {
      this.readSeen = true;
      this.maybeJoin();
    }
    if (s.status === 'error' && s.reason === 'remote-gone' && this.host.sync.getAccess() && this.live) {
      this.live.lose();
    }
    this.host.roleChanged();
    this.noteCanSave();
    this.changed();
  }

  private noteCanSave(): void {
    const now = this.canSave();
    if (now === this.lastCanSave) return;
    this.lastCanSave = now;
    this.live?.canSaveChanged();
  }

  changed(): void {
    if (this.host.closed()) return;
    const collab = this.live;
    const access = this.host.sync.getAccess();
    this.host.sync.setStandby(collab !== null && collab.isJoined() && collab.saver() === 'peer');
    let next: CollabState;
    if (!collab || this.cryptoMissing || !access || !this.host.sync.getLink()) next = collab?.isLost() ? { status: 'access-lost' } : COLLAB_OFF;
    else if (collab.isLost()) next = { status: 'access-lost' };
    else if (!collab.isJoined()) next = { status: 'connecting' };
    else next = collab.state();
    if (JSON.stringify(next) === JSON.stringify(this.collabState)) return;
    this.collabState = next;
    for (const listener of [...this.collabListeners]) listener(next);
  }

  makesVersions(): boolean {
    if (this.host.role() === 'viewer') return false;
    const collab = this.live;
    return !collab || !collab.isJoined() || !collab.knowsPeer() || collab.saver() === 'me';
  }
}
