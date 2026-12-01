import {
  EMPTY_PERSONAL_DATA,
  mergePersonalData,
  sameOrganization,
  samePersonalData,
  shareablePersonalData,
  type PersonalData,
} from '@core/domain';
import type { PersonalSync, PersonalSyncState, Ports } from '../index';
import { PersonalAccessError, PersonalDataNewerError, type PersonalRemotePort } from '../ports/personal-remote';
import { EMPTY_PERSONAL_SYNC_RECORD, type PersonalSyncChoice, type PersonalSyncRecord, type PersonalSyncStorePort } from '../ports/personal-sync-store';
import { PersonalWordError, type PersonalWordsPort } from '../features/spelling/personal-words-port';
import type { OrganizationPort } from '../ports/organization';
import { RemoteAuthError, RemoteNetworkError, RemoteQuotaError } from '../shared/ports/remote-store';
import { organizationOf } from './project-list';
import { spellingPorts } from '../features/spelling/spelling';

/*
 * The sync of one person's own data with their Google Drive (M4g, Task 6): the
 * organization (tags, archived, trashed, left) and the personal words, merged
 * three ways (mergePersonalData) against the base kept from the last sync.
 *
 * When: right after sign-in while it is on; PERSONAL_SYNC_DEBOUNCE_MS after the
 * last change of the organization or the words (here or in another tab); every
 * PERSONAL_SYNC_PULL_MS while it is on and signed in, to pick up what another
 * computer wrote; PERSONAL_SYNC_RETRY_MS after a sync that failed while signed
 * in. Never two syncs at once: a request while one runs makes it run once more.
 *
 * One sync, step by step:
 *  1. The record (base, account) from the device store. A base written for
 *     another account is not used.
 *  2. read() Drive's document (null: none yet, or it was removed; then the base
 *     is not used either, so the merge is a union and the device loses nothing).
 *  3. The device's organization and words; merged = merge(base, device, drive).
 *  4. If the shareable part (no `local:` key) differs from Drive's: write() it
 *     with Drive's revision. Saved false (someone wrote first): from 2 again, at
 *     most PERSONAL_SYNC_ATTEMPTS times.
 *  5. The merged result onto the device: the organization through update(),
 *     merged again with whatever the person changed since step 3 (nothing of
 *     theirs is overwritten); the words by difference (remove, then add).
 *  6. The base := what Drive now holds, saved with the account and the time.
 *
 * Drive first, then the device, then the base. A crash (or a failure) after 4
 * leaves Drive with the merge and the device and the base as they were: the
 * next sync merges (old base, device, merged) and gets the merge again, since
 * every change of the device is already in it. After 5, before 6: device and
 * Drive agree, the base is old; merging two equal sides gives that value. A
 * failure before 4 changes nothing anywhere.
 *
 * Echo: writing to the device fires its onChange; the debounced sync that
 * follows first compares the device with what the last sync left there and
 * does nothing when they are the same.
 */

/** The wait after a change before a sync. */
export const PERSONAL_SYNC_DEBOUNCE_MS = 2_000;
/** How often a sync runs anyway while on and signed in, to receive another computer's changes. */
export const PERSONAL_SYNC_PULL_MS = 5 * 60_000;
/** The wait before trying again after a sync that failed while signed in (offline, an error). */
export const PERSONAL_SYNC_RETRY_MS = 30_000;
/** Reads and writes in one sync while Drive's revision keeps moving. */
export const PERSONAL_SYNC_ATTEMPTS = 5;

/** The device's record while the composition passes no store: kept as long as the app. */
class AppPersonalSyncStore implements PersonalSyncStorePort {
  private record: PersonalSyncRecord = EMPTY_PERSONAL_SYNC_RECORD;
  load(): Promise<PersonalSyncRecord> {
    return Promise.resolve(this.record);
  }
  save(record: PersonalSyncRecord): Promise<void> {
    this.record = record;
    return Promise.resolve();
  }
}

const OFF: PersonalSyncState = Object.freeze({ status: 'off', syncedAt: null });

type Outcome = { status: 'synced' | 'offline' } | { status: 'error'; reason: 'newer-app' | 'remote-full' | 'other' };

type Again = 'none' | 'echo' | 'full';

export class AppPersonalSync implements PersonalSync {
  private readonly remote: PersonalRemotePort | null;
  private readonly store: PersonalSyncStorePort;
  private readonly organization: OrganizationPort;
  private readonly words: PersonalWordsPort;
  private record: PersonalSyncRecord = EMPTY_PERSONAL_SYNC_RECORD;
  private loaded = false;
  private readonly ready: Promise<void>;
  private current: PersonalSyncState = OFF;
  private readonly listeners = new Set<() => void>();
  private outcome: Outcome | null = null;
  /** turnOn could not ask (the window did not open): shown as 'error' until the next turnOn or turnOff. */
  private requestFailed = false;
  private syncing = false;
  private running: Promise<void> | null = null;
  /** A request that came during a run: none, one that may be the echo of the run's own device write, or a full one. */
  private again: Again = 'none';
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pullTimer: ReturnType<typeof setTimeout> | null = null;
  /** What the last sync left on the device, for the echo check. */
  private lastDevice: PersonalData | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly ports: Ports) {
    this.remote = ports.personalRemote ?? null;
    this.store = ports.personalSyncStore ?? new AppPersonalSyncStore();
    this.organization = organizationOf(ports);
    this.words = spellingPorts(ports).personalWords;
    if (!this.remote) {
      this.ready = Promise.resolve();
      return;
    }
    this.ready = this.store.load().then(
      (record) => {
        this.record = record;
        this.loaded = true;
        this.remote?.askAtSignIn?.(record.choice === 'on');
        this.publish();
        if (record.choice === 'on') this.request('now');
      },
      () => {
        // An unreadable store: off, as on a new device.
        this.loaded = true;
      },
    );
    this.organization.onChange(() => this.request('later'));
    this.words.onChange(() => this.request('later'));
    ports.auth.onState((s) => {
      this.publish();
      // eslint-disable-next-line openleaf/no-unhandled-chain -- temporary: ready never rejects; the file's owner adds the handler
      if (s.status === 'signed-in') void this.ready.then(() => this.request('now'));
      else this.clearPull();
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
    // Nothing awaited before the request when the record is loaded (it is, long before a click): the window opens inside the click.
    if (!this.loaded) await this.ready;
    this.requestFailed = false;
    if (this.ports.auth.getState().status === 'signed-in' && !remote.granted()) {
      let answer: 'granted' | 'declined';
      try {
        answer = await remote.request();
      } catch {
        this.requestFailed = true;
        this.publish();
        return;
      }
      if (answer === 'declined') {
        await this.decline();
        return;
      }
    }
    this.outcome = null;
    await this.setChoice('on');
    // Signed out: the next sign-in asks for the permission with it (askAtSignIn) and syncs.
    if (this.ports.auth.getState().status === 'signed-in') await this.trigger(false);
  }

  turnOff(): void {
    if (!this.remote) return;
    this.requestFailed = false;
    this.clearDebounce();
    this.clearPull();
    void this.setChoice('off');
  }

  // --- internals ---

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }

  private compute(): PersonalSyncState {
    if (!this.remote) return OFF;
    const syncedAt = this.record.syncedAt;
    if (this.record.choice === 'off') return this.requestFailed ? { status: 'error', syncedAt, reason: 'other' } : { status: 'off', syncedAt };
    if (this.record.choice === 'declined') return { status: 'declined', syncedAt };
    if (this.syncing) return { status: 'syncing', syncedAt };
    if (this.ports.auth.getState().status !== 'signed-in') return { status: 'offline', syncedAt };
    const o = this.outcome;
    if (o === null) return { status: 'syncing', syncedAt };
    return o.status === 'error' ? { status: 'error', syncedAt, reason: o.reason } : { status: o.status, syncedAt };
  }

  /** Replaces the state object only when something in it changed (the same object while unchanged). */
  private publish(): void {
    const next = this.compute();
    const c = this.current;
    if (c.status === next.status && c.syncedAt === next.syncedAt && c.reason === next.reason) return;
    this.current = next;
    this.emit();
  }

  /** One save at a time, each a whole record built on the last. */
  private saveRecord(patch: Partial<PersonalSyncRecord>): Promise<void> {
    this.record = { ...this.record, ...patch };
    const record = this.record;
    this.saving = this.saving.then(() => this.store.save(record)).catch(() => {
      // The choice stays for this session; the next save writes the whole record again.
    });
    return this.saving;
  }

  private async setChoice(choice: PersonalSyncChoice): Promise<void> {
    this.remote?.askAtSignIn?.(choice === 'on');
    const done = this.saveRecord({ choice });
    this.publish();
    await done;
  }

  /** The permission was declined or is missing: nothing asks again until turnOn. */
  private async decline(): Promise<void> {
    this.clearDebounce();
    this.clearPull();
    await this.setChoice('declined');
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

  /** Read through a method: the compiler would otherwise take `again` as still 'none' after the await. */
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
    if (!remote || this.record.choice !== 'on') return;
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
    try {
      if (checkEcho && this.lastDevice && samePersonalData(await this.loadDevice(), this.lastDevice)) return;
      this.syncing = true;
      this.publish();
      const account = auth.account.email;
      const kept = this.record.account === account ? this.record.base : null;
      for (let attempt = 0; attempt < PERSONAL_SYNC_ATTEMPTS; attempt++) {
        const doc = await remote.read();
        // Never trusted, and never a `local:` key from elsewhere.
        const drive = doc ? shareablePersonalData(doc.data) : EMPTY_PERSONAL_DATA;
        // No document (none yet, or removed): no base, so the merge is a union and nothing is taken from the device.
        const base = doc && kept ? kept : EMPTY_PERSONAL_DATA;
        const device = await this.loadDevice();
        const merged = mergePersonalData(base, device, drive);
        const shared = shareablePersonalData(merged);
        if (!samePersonalData(shared, drive) || (!doc && !samePersonalData(shared, EMPTY_PERSONAL_DATA))) {
          const result = await remote.write(shared, doc?.revision ?? null);
          if (!result.saved) continue;
        }
        // Turned off meanwhile: Drive holds the merge, the device and the base stay as they were (the next sync repairs it).
        if (this.record.choice !== 'on') return;
        const refused = await this.writeDevice(device, merged);
        const at = this.ports.now();
        // A word the device could not take (its list full) is left out of the base: the next sync sees it as Drive's, not as removed here.
        const base2 = refused.size === 0 ? shared : { organization: shared.organization, words: shared.words.filter((w) => !refused.has(w)) };
        await this.saveRecord({ base: base2, account, syncedAt: at });
        // What this sync put on the device (not a fresh read: a change the person made meanwhile must still sync).
        this.lastDevice = { organization: merged.organization, words: refused.size === 0 ? merged.words : merged.words.filter((w) => !refused.has(w)) };
        this.outcome = { status: 'synced' };
        return;
      }
      this.outcome = { status: 'error', reason: 'other' };
    } catch (error) {
      if (error instanceof PersonalAccessError) {
        this.syncing = false;
        await this.decline();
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

  /**
   * The merged result onto the device, against the snapshot `before` the merge was made from: the organization is
   * merged once more with what the person changed since (three ways, the snapshot as the base); the words change by
   * difference with the snapshot, so a word added meanwhile stays.
   */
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
        // The device's list is full: that word stays in Drive (and out of the base) and comes once there is room.
        if (!(error instanceof PersonalWordError)) throw error;
        refused.add(w);
      }
    }
    return refused;
  }
}
