import {
  EMPTY_PERSONAL_DATA,
  mergePersonalData,
  sameOrganization,
  samePersonalData,
  shareablePersonalData,
  type PersonalData,
} from '@core/domain';
import type { PersonalSync, PersonalSyncPorts as Ports, PersonalSyncState } from './api';
import { PersonalAccessError, PersonalDataNewerError, type PersonalRemotePort } from './personal-remote-port';
import { EMPTY_PERSONAL_SYNC_RECORD, type PersonalSyncChoice, type PersonalSyncPending, type PersonalSyncRecord, type PersonalSyncStorePort } from './personal-sync-store-port';
import { PersonalWordError, type PersonalWordsPort } from '../spelling/personal-words-port';
import type { OrganizationPort } from '../project-list/organization-port';
import { AuthOtherAccountError } from '../../shared/ports/auth';
import { RemoteAuthError, RemoteNetworkError, RemoteQuotaError } from '../../shared/ports/remote-store';

export const PERSONAL_SYNC_DEBOUNCE_MS = 2_000;
export const PERSONAL_SYNC_PULL_MS = 5 * 60_000;
export const PERSONAL_SYNC_RETRY_MS = 30_000;
export const PERSONAL_SYNC_ATTEMPTS = 5;

const OFF: PersonalSyncState = Object.freeze({ status: 'off', syncedAt: null });

type Outcome = { status: 'synced' | 'offline' } | { status: 'error'; reason: 'newer-app' | 'remote-full' | 'other' };

type Again = 'none' | 'echo' | 'full';

function takesBase(stored: PersonalSyncRecord, account: string, lateOver: PersonalSyncRecord | null): boolean {
  return lateOver === null || stored.account === account || (stored.account === lateOver.account && stored.syncedAt === lateOver.syncedAt);
}

function samePending(a: PersonalSyncPending, b: PersonalSyncPending): boolean {
  return a.account === b.account && samePersonalData(a.device, b.device) && samePersonalData(a.merged, b.merged);
}

function without(data: PersonalData, refused: ReadonlySet<string>): PersonalData {
  return refused.size === 0 ? data : { organization: data.organization, words: data.words.filter((w) => !refused.has(w)) };
}

export class AppPersonalSync implements PersonalSync {
  private readonly remote: PersonalRemotePort | null;
  private readonly store: PersonalSyncStorePort;
  private readonly organization: OrganizationPort;
  private readonly words: PersonalWordsPort;
  private record: PersonalSyncRecord = EMPTY_PERSONAL_SYNC_RECORD;
  private seen: PersonalSyncChoice = EMPTY_PERSONAL_SYNC_RECORD.choice;
  private decisions = 0;
  private loaded = false;
  private readonly ready: Promise<void>;
  private current: PersonalSyncState = OFF;
  private readonly listeners = new Set<() => void>();
  private outcome: Outcome | null = null;
  private requestFailed: 'other-account' | 'other' | null = null;
  private windows = 0;
  private syncing = false;
  private running: Promise<void> | null = null;
  private again: Again = 'none';
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pullTimer: ReturnType<typeof setTimeout> | null = null;
  private lastDevice: PersonalData | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly ports: Ports) {
    this.remote = ports.personalRemote;
    this.store = ports.personalSyncStore;
    this.organization = ports.organization;
    this.words = ports.personalWords;
    if (!this.remote) {
      this.ready = Promise.resolve();
      return;
    }
    this.ready = this.store.load().then(
      async (record) => {
        this.record = record;
        this.seen = record.choice;
        this.loaded = true;
        this.remote?.askAtSignIn?.(record.choice === 'on');
        this.publish();
        if (record.pending) {
          await this.finishPending().catch(() => {});
        }
        if (record.choice === 'on') this.request('now');
      },
      () => {
        this.loaded = true;
      },
    );
    this.organization.onChange(() => this.request('later'));
    this.words.onChange(() => this.request('later'));
    ports.auth.onState((s) => {
      this.publish();
      if (s.status === 'signed-in') {
        void this.ready
          .then(() => this.request('now'))
          .catch(() => {});
      } else this.clearPull();
    });
  }

  state(): PersonalSyncState {
    return this.current;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async turnOn(): Promise<void> {
    const remote = this.remote;
    if (!remote) return;
    if (!this.loaded) await this.ready;
    this.requestFailed = null;
    if (this.ports.auth.getState().status === 'signed-in' && !remote.granted()) {
      let answer: 'granted' | 'declined' | 'ended';
      try {
        const asked = remote.request();
        this.windows++;
        this.publish();
        answer = await asked.finally(() => this.windows--);
      } catch (error) {
        this.requestFailed = error instanceof AuthOtherAccountError ? 'other-account' : 'other';
        this.publish();
        return;
      }
      if (answer === 'declined') {
        await this.decline();
        return;
      }
      if (answer === 'ended') {
        this.publish();
        return;
      }
    }
    this.outcome = null;
    await this.setChoice('on');
    if (this.ports.auth.getState().status === 'signed-in') await this.trigger(false);
  }

  turnOff(): void {
    if (!this.remote) return;
    this.requestFailed = null;
    this.clearDebounce();
    this.clearPull();
    void this.setChoice('off');
  }

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  private compute(): PersonalSyncState {
    const state = this.computeSync();
    return this.windows > 0 ? { ...state, asking: true } : state;
  }

  private computeSync(): PersonalSyncState {
    if (!this.remote) return OFF;
    const syncedAt = this.record.syncedAt;
    if (this.record.choice !== 'on' && this.requestFailed === 'other-account') return { status: 'error', syncedAt, reason: 'other-account' };
    if (this.record.choice === 'off') return this.requestFailed ? { status: 'error', syncedAt, reason: 'other' } : { status: 'off', syncedAt };
    if (this.record.choice === 'declined') return { status: 'declined', syncedAt };
    if (this.syncing) return { status: 'syncing', syncedAt };
    if (this.ports.auth.getState().status !== 'signed-in') return { status: 'offline', syncedAt };
    const o = this.outcome;
    if (o === null) return { status: 'syncing', syncedAt };
    return o.status === 'error' ? { status: 'error', syncedAt, reason: o.reason } : { status: o.status, syncedAt };
  }

  private publish(): void {
    const next = this.compute();
    const c = this.current;
    if (c.status === next.status && c.syncedAt === next.syncedAt && c.reason === next.reason && c.asking === next.asking) return;
    this.current = next;
    this.emit();
  }

  private updateRecord(change: (stored: PersonalSyncRecord) => PersonalSyncRecord, then: (stored: PersonalSyncRecord) => void): Promise<void> {
    this.saving = this.saving
      .then(async () => then(await this.store.update(change)))
      .catch(() => {});
    return this.saving;
  }

  private async setChoice(choice: PersonalSyncChoice): Promise<void> {
    this.decisions++;
    this.remote?.askAtSignIn?.(choice === 'on');
    this.record = { ...this.record, choice };
    const done = this.updateRecord(
      (stored) => ({ ...stored, choice }),
      (stored) => {
        this.seen = stored.choice;
        this.record = { ...stored, choice: this.record.choice };
      },
    );
    this.publish();
    await done;
  }

  private changedElsewhere(stored: PersonalSyncRecord): boolean {
    return stored.choice !== this.seen && stored.choice !== 'on';
  }

  private adopt(stored: PersonalSyncRecord): void {
    const choice = this.changedElsewhere(stored) ? stored.choice : this.record.choice;
    const stops = this.record.choice === 'on' && choice !== 'on';
    this.seen = stored.choice;
    this.record = { ...stored, choice };
    if (stops) {
      this.remote?.askAtSignIn?.(false);
      this.clearDebounce();
      this.clearPull();
    }
    this.publish();
  }

  private async stillOn(): Promise<boolean> {
    let stored: PersonalSyncRecord;
    try {
      stored = await this.store.load();
    } catch {
      this.record = { ...this.record, pending: undefined };
      return this.record.choice === 'on';
    }
    this.adopt(stored);
    return this.record.choice === 'on';
  }

  private signedInAs(account: string): boolean {
    const s = this.ports.auth.getState();
    return s.status === 'signed-in' && s.account.email === account;
  }

  private signedInAsAnother(account: string): boolean {
    const s = this.ports.auth.getState();
    return s.status === 'signed-in' && s.account.email !== account;
  }

  private tokenReplaced(sentWith: string | null): boolean {
    const token = this.ports.auth.token();
    return token !== null && token !== sentWith;
  }

  private saveBase(base: PersonalData, account: string, syncedAt: number, lateOver: PersonalSyncRecord | null = null): Promise<void> {
    return this.updateRecord(
      (stored) => (takesBase(stored, account, lateOver) ? { choice: stored.choice, base, account, syncedAt } : stored),
      (stored) => this.adopt(stored),
    );
  }

  private savePending(pending: PersonalSyncPending, lateOver: PersonalSyncRecord | null): Promise<void> {
    return this.updateRecord(
      (stored) => (takesBase(stored, pending.account, lateOver) ? { ...stored, pending } : stored),
      (stored) => this.adopt(stored),
    );
  }

  private async finishPending(): Promise<void> {
    const pending = this.record.pending;
    if (!pending || this.signedInAsAnother(pending.account)) return;
    const base = without(pending.merged, await this.writeDevice(pending.device, pending.merged));
    const syncedAt = this.ports.now();
    await this.updateRecord(
      (stored) => (stored.pending && samePending(stored.pending, pending) ? { choice: stored.choice, base, account: pending.account, syncedAt } : stored),
      (stored) => this.adopt(stored),
    );
  }

  private async decline(): Promise<void> {
    this.clearDebounce();
    this.clearPull();
    await this.setChoice('declined');
  }

  private async declineIfStillOn(): Promise<void> {
    this.clearDebounce();
    this.clearPull();
    if (this.record.choice !== 'on') return;
    const decided = this.decisions;
    const decidedSince = (): boolean => this.decisions !== decided || this.record.choice !== 'on';
    await this.updateRecord(
      (stored) => (stored.choice === 'on' ? { ...stored, choice: 'declined' } : stored),
      (stored) => {
        if (decidedSince()) {
          this.seen = stored.choice;
          this.record = { ...stored, choice: this.record.choice };
          this.publish();
          return;
        }
        this.adopt(stored);
      },
    );
    if (!decidedSince()) {
      this.remote?.askAtSignIn?.(false);
      this.record = { ...this.record, choice: 'declined' };
      this.publish();
    }
  }

  private request(when: 'now' | 'later'): void {
    if (!this.remote || this.record.choice !== 'on') return;
    this.clearDebounce();
    if (when === 'later') {
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        void this.trigger(true);
      }, PERSONAL_SYNC_DEBOUNCE_MS);
      return;
    }
    void this.trigger(false);
  }

  private trigger(checkEcho: boolean): Promise<void> {
    if (this.running) {
      if (!checkEcho) this.again = 'full';
      else if (this.again === 'none') this.again = 'echo';
      return this.running;
    }
    this.running = this.loop(checkEcho).finally(() => {
      this.running = null;
      this.publish();
    });
    return this.running;
  }

  private async loop(checkEcho: boolean): Promise<void> {
    let echo = checkEcho;
    let again: Again;
    do {
      this.again = 'none';
      await this.syncOnce(echo);
      again = this.pendingAgain();
      echo = again === 'echo';
    } while (again !== 'none' && this.record.choice === 'on');
    this.armPull();
  }

  private pendingAgain(): Again {
    return this.again;
  }

  private armPull(): void {
    this.clearPull();
    if (this.record.choice !== 'on' || this.ports.auth.getState().status !== 'signed-in') return;
    const wait = this.outcome?.status === 'synced' ? PERSONAL_SYNC_PULL_MS : PERSONAL_SYNC_RETRY_MS;
    this.pullTimer = setTimeout(() => {
      this.pullTimer = null;
      this.request('now');
    }, wait);
  }

  private clearPull(): void {
    if (this.pullTimer !== null) clearTimeout(this.pullTimer);
    this.pullTimer = null;
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
  }

  private async loadDevice(): Promise<PersonalData> {
    const [organization, words] = await Promise.all([this.organization.load(), this.words.words()]);
    return { organization, words };
  }

  private async syncOnce(checkEcho: boolean): Promise<void> {
    const remote = this.remote;
    if (!remote || this.record.choice !== 'on' || !(await this.stillOn())) return;
    const auth = this.ports.auth.getState();
    if (auth.status !== 'signed-in') {
      this.outcome = { status: 'offline' };
      this.publish();
      return;
    }
    if (!remote.granted()) {
      await this.decline();
      return;
    }
    const account = auth.account.email;
    const goOn = async (): Promise<boolean> => (await this.stillOn()) && this.signedInAs(account);
    let sentWith: string | null = null;
    try {
      await this.finishPending();
      if (checkEcho && this.lastDevice && samePersonalData(await this.loadDevice(), this.lastDevice)) return;
      this.syncing = true;
      this.publish();
      for (let attempt = 0; attempt < PERSONAL_SYNC_ATTEMPTS; attempt++) {
        if (!(await goOn())) return this.stopped(account);
        const kept = this.record.account === account ? this.record.base : null;
        sentWith = this.ports.auth.token();
        const doc = await remote.read();
        if (!this.signedInAs(account)) return this.stopped(account);
        const drive = doc ? shareablePersonalData(doc.data) : EMPTY_PERSONAL_DATA;
        const base = doc && kept ? kept : EMPTY_PERSONAL_DATA;
        const device = await this.loadDevice();
        const merged = mergePersonalData(base, device, drive);
        const shared = shareablePersonalData(merged);
        let readAtWrite: PersonalSyncRecord | null = null;
        if (!samePersonalData(shared, drive) || (!doc && !samePersonalData(shared, EMPTY_PERSONAL_DATA))) {
          if (!(await goOn())) return this.stopped(account);
          const before = this.record;
          sentWith = this.ports.auth.token();
          const result = await remote.write(shared, doc?.revision ?? null);
          if (!result.saved) continue;
          readAtWrite = before;
        }
        let lateOver: PersonalSyncRecord | null = null;
        if (!(await goOn())) {
          if (readAtWrite === null || this.signedInAsAnother(account)) return this.stopped(account);
          lateOver = readAtWrite;
        }
        if (!samePersonalData(merged, device)) {
          await this.savePending({ device: shareablePersonalData(device), merged: shared, account }, lateOver);
          if (this.signedInAsAnother(account)) return this.stopped(account);
        }
        const refused = await this.writeDevice(device, merged);
        await this.saveBase(without(shared, refused), account, this.ports.now(), lateOver);
        this.lastDevice = without(merged, refused);
        if (lateOver) return this.stopped(account);
        this.outcome = { status: 'synced' };
        return;
      }
      this.outcome = { status: 'error', reason: 'other' };
    } catch (error) {
      if (error instanceof PersonalAccessError && !this.signedInAs(account)) return this.stopped(account);
      if (error instanceof PersonalAccessError && remote.granted() && this.tokenReplaced(sentWith)) {
        this.again = 'full';
        return;
      }
      if (error instanceof PersonalAccessError) {
        this.syncing = false;
        await this.declineIfStillOn();
        return;
      }
      if (error instanceof RemoteAuthError || error instanceof RemoteNetworkError) this.outcome = { status: 'offline' };
      else if (error instanceof PersonalDataNewerError) this.outcome = { status: 'error', reason: 'newer-app' };
      else if (error instanceof RemoteQuotaError) this.outcome = { status: 'error', reason: 'remote-full' };
      else this.outcome = { status: 'error', reason: 'other' };
    } finally {
      this.syncing = false;
      this.publish();
    }
  }

  private stopped(account: string): void {
    if (this.record.choice === 'on' && !this.signedInAs(account)) this.outcome = { status: 'offline' };
  }

  private async writeDevice(before: PersonalData, merged: PersonalData): Promise<Set<string>> {
    await this.organization.update((current) =>
      sameOrganization(current, before.organization)
        ? merged.organization
        : mergePersonalData({ organization: before.organization, words: [] }, { organization: current, words: [] }, { organization: merged.organization, words: [] }).organization,
    );
    const refused = new Set<string>();
    const now = new Set(merged.words);
    const was = new Set(before.words);
    for (const w of before.words) if (!now.has(w)) await this.words.remove(w);
    for (const w of merged.words) {
      if (was.has(w)) continue;
      try {
        await this.words.add(w);
      } catch (error) {
        if (!(error instanceof PersonalWordError)) throw error;
        refused.add(w);
      }
    }
    return refused;
  }
}
