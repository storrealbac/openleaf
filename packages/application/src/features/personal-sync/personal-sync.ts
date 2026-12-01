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
import { EMPTY_PERSONAL_SYNC_RECORD, type PersonalSyncChoice, type PersonalSyncRecord, type PersonalSyncStorePort } from './personal-sync-store-port';
import { PersonalWordError, type PersonalWordsPort } from '../spelling/personal-words-port';
import type { OrganizationPort } from '../project-list/organization-port';
import { RemoteAuthError, RemoteNetworkError, RemoteQuotaError } from '../../shared/ports/remote-store';

/*
 * The sync of one person's own data with their Google Drive (M4g, Task 6): the
 * organization (tags, archived, trashed, left) and the personal words, merged
 * three ways (mergePersonalData) against the base kept from the last sync.
 *
 * When: right after sign-in while it is on; PERSONAL_SYNC_DEBOUNCE_MS after the
 * last change of the organization or the words (here or in another tab); every
 * PERSONAL_SYNC_PULL_MS while it is on and signed in, to pick up what another
 * computer wrote; PERSONAL_SYNC_RETRY_MS after a sync that failed while signed
 * in. Never two syncs at once in one tab: a request while one runs makes it run
 * once more.
 *
 * Every tab of the browser shares the device's record, so a sync reads it from
 * the store again before each step that acts (the read of Drive, the write to
 * Drive, the write to the device), not from this tab's copy. 'off' or
 * 'declined' stored by another tab wins: the sync writes nothing more to
 * Drive, and this tab shows it. A sync belongs to the account signed in when it
 * started: once another account (or none) is signed in, it writes nothing more
 * to Drive, and a sign-in of the other account syncs again with no base. Only
 * a missing permission while that same account is signed in, and while the
 * stored choice is still 'on', is 'declined': a sync turned off stays off.
 * Before its own write to Drive has succeeded, such a check stops the sync.
 * After it, the sync still writes the device and saves the base for its
 * account (Drive already holds the merge; a base left behind would make an item
 * removed elsewhere later look added here), unless another account is signed
 * in by then.
 *
 * One sync, step by step:
 *  1. The record (base, account) from the device store, as stored now. A base
 *     written for another account is not used.
 *  2. read() Drive's document (null: none yet, or it was removed; then the base
 *     is not used either, so the merge is a union and the device loses nothing).
 *  3. The device's organization and words; merged = merge(base, device, drive).
 *  4. If the shareable part (no `local:` key) differs from Drive's: write() it
 *     with Drive's revision. Saved false (someone wrote first): from 2 again, at
 *     most PERSONAL_SYNC_ATTEMPTS times.
 *  5. The merged result onto the device: the organization through update(),
 *     merged again with whatever the person changed since step 3 (nothing of
 *     theirs is overwritten); the words by difference (remove, then add).
 *  6. The base := what Drive now holds, saved with the account and the time,
 *     in one store update that keeps the stored choice (another tab may have
 *     turned the sync off meanwhile).
 *
 * Drive first, then the device, then the base. A crash (or a failure) after 4
 * leaves Drive with the merge and the device and the base as they were: the
 * next sync merges (old base, device, merged) and gets the merge again, since
 * every change of the device is already in it. After 5, before 6: device and
 * Drive agree, the base is old; merging two equal sides gives that value, but
 * only while they stay equal: if another computer removes an item the device
 * just took from Drive before this device syncs again, the old base makes the
 * device's copy look added here, and the item comes back (a page closed in the
 * milliseconds between 5 and 6; not handled). A failure before 4 changes
 * nothing anywhere.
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

const OFF: PersonalSyncState = Object.freeze({ status: 'off', syncedAt: null });

type Outcome = { status: 'synced' | 'offline' } | { status: 'error'; reason: 'newer-app' | 'remote-full' | 'other' };

type Again = 'none' | 'echo' | 'full';

export class AppPersonalSync implements PersonalSync {
  private readonly remote: PersonalRemotePort | null;
  private readonly store: PersonalSyncStorePort;
  private readonly organization: OrganizationPort;
  private readonly words: PersonalWordsPort;
  /** This tab's copy of the record; its choice is what this tab decided, or took from the store (adopt). */
  private record: PersonalSyncRecord = EMPTY_PERSONAL_SYNC_RECORD;
  /** The choice the store held when this tab last read or wrote it: a stored choice that differs is another tab's. */
  private seen: PersonalSyncChoice = EMPTY_PERSONAL_SYNC_RECORD.choice;
  /**
   * How many choices this tab has set (setChoice). A store update compares it to tell whether the person decided here
   * while it ran: an off followed by an on leaves the choice's value as it was, not this count.
   */
  private decisions = 0;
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
    // null: a page without Google Drive (Ports.personalRemote); the sync stays off.
    this.remote = ports.personalRemote;
    this.store = ports.personalSyncStore;
    this.organization = ports.organization;
    this.words = ports.personalWords;
    if (!this.remote) {
      this.ready = Promise.resolve();
      return;
    }
    this.ready = this.store.load().then(
      (record) => {
        this.record = record;
        this.seen = record.choice;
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
      if (s.status === 'signed-in') {
        void this.ready
          .then(() => this.request('now'))
          .catch(() => {
            // `ready` handles its own failure and request() does not throw: nothing to report.
          });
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

  /** One store update at a time from this tab, in the order they were asked for. */
  private updateRecord(change: (stored: PersonalSyncRecord) => PersonalSyncRecord, then: (stored: PersonalSyncRecord) => void): Promise<void> {
    this.saving = this.saving
      .then(async () => then(await this.store.update(change)))
      .catch(() => {
        // The choice stays for this session; the next update writes it again.
      });
    return this.saving;
  }

  /** This tab's own decision: written over whatever is stored, and kept here (a later decision here wins over it). */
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

  /** A choice stored by another tab: 'off' or 'declined' is taken (this tab stops); 'on' is not (as before a reload). */
  private changedElsewhere(stored: PersonalSyncRecord): boolean {
    return stored.choice !== this.seen && stored.choice !== 'on';
  }

  /** Takes the stored record: its base, account and time always, its choice when another tab stored off or declined. */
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

  /** Reads the record again and answers whether this tab still syncs. An unreadable store leaves this tab's copy, as at load. */
  private async stillOn(): Promise<boolean> {
    let stored: PersonalSyncRecord;
    try {
      stored = await this.store.load();
    } catch {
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

  /**
   * The base after a sync whose merge is in Drive and on the device: saved even when the sync was turned off or the
   * account signed out meanwhile (it is what that account's document holds, and the device matches it), but never with
   * a choice: the stored one is kept, so another tab's 'off' stays. `lateOver`: the record this sync read before its
   * Drive write, given when it goes on after a check failed; then the base is written only over a record of the same
   * account or over that one unchanged, so a base another tab's sync stored for another account meanwhile stays.
   */
  private saveBase(base: PersonalData, account: string, syncedAt: number, lateOver: PersonalSyncRecord | null = null): Promise<void> {
    return this.updateRecord(
      (stored) =>
        lateOver === null || stored.account === account || (stored.account === lateOver.account && stored.syncedAt === lateOver.syncedAt)
          ? { ...stored, base, account, syncedAt }
          : stored,
      (stored) => this.adopt(stored),
    );
  }

  /** The permission was declined or is missing: nothing asks again until turnOn. */
  private async decline(): Promise<void> {
    this.clearDebounce();
    this.clearPull();
    await this.setChoice('declined');
  }

  /**
   * A sync found no permission: 'declined' is stored only over a stored 'on', decided inside the store's one-step
   * update, so an 'off' stored by this tab or another one a moment earlier is never overwritten. The tab then takes
   * what is stored (declined, or the other tab's off), unless the person decided here while the update ran: that later
   * decision wins, as in setChoice, and its own update, queued behind this one, stores it. Any decision counts, even an
   * off followed by an on, which leaves the choice's value as it was. A store that cannot be written: declined for this
   * session, as decline() leaves it, unless the person decided here meanwhile.
   */
  private async declineIfStillOn(): Promise<void> {
    this.clearDebounce();
    this.clearPull();
    if (this.record.choice !== 'on') return;
    const decided = this.decisions;
    const decidedSince = (): boolean => this.decisions !== decided || this.record.choice !== 'on';
    await this.updateRecord(
      (stored) => (stored.choice === 'on' ? { ...stored, choice: 'declined' } : stored),
      (stored) => {
        // The 'declined' just stored is this tab's own, not another tab's: adopting it would hide the later decision.
        if (decidedSince()) {
          this.seen = stored.choice;
          this.record = { ...stored, choice: this.record.choice };
          this.publish();
          return;
        }
        this.adopt(stored);
      },
    );
    // Still 'on' with no decision here when the update failed, or when the stored choice is one this tab had already
    // seen (its own last write did not land), which adopt() leaves to this tab: declined for this session either way.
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
    // Checked after every await and before every write: off elsewhere, or another account (or none) signed in, ends the sync.
    const goOn = async (): Promise<boolean> => (await this.stillOn()) && this.signedInAs(account);
    try {
      if (checkEcho && this.lastDevice && samePersonalData(await this.loadDevice(), this.lastDevice)) return;
      this.syncing = true;
      this.publish();
      for (let attempt = 0; attempt < PERSONAL_SYNC_ATTEMPTS; attempt++) {
        // The base as stored now, read before Drive and the device: another tab's sync may have moved it since.
        if (!(await goOn())) return this.stopped(account);
        const kept = this.record.account === account ? this.record.base : null;
        const doc = await remote.read();
        // Read with the token of now: another account's document is not this sync's.
        if (!this.signedInAs(account)) return this.stopped(account);
        // Never trusted, and never a `local:` key from elsewhere.
        const drive = doc ? shareablePersonalData(doc.data) : EMPTY_PERSONAL_DATA;
        // No document (none yet, or removed): no base, so the merge is a union and nothing is taken from the device.
        const base = doc && kept ? kept : EMPTY_PERSONAL_DATA;
        const device = await this.loadDevice();
        const merged = mergePersonalData(base, device, drive);
        const shared = shareablePersonalData(merged);
        // The record as stored just before this attempt's Drive write; null: no write in this attempt.
        let readAtWrite: PersonalSyncRecord | null = null;
        if (!samePersonalData(shared, drive) || (!doc && !samePersonalData(shared, EMPTY_PERSONAL_DATA))) {
          if (!(await goOn())) return this.stopped(account);
          const before = this.record;
          const result = await remote.write(shared, doc?.revision ?? null);
          if (!result.saved) continue;
          readAtWrite = before;
        }
        let lateOver: PersonalSyncRecord | null = null;
        if (!(await goOn())) {
          // Nothing written to Drive in this attempt: Drive is ahead of the device and the base, which the next merge
          // handles, so the sync stops. Another account signed in: stop too, so the device and the base never take
          // this account's merge on that account's behalf.
          if (readAtWrite === null || this.signedInAsAnother(account)) return this.stopped(account);
          // Drive already holds the merge (signed out, expired, signing in, or off stored by another tab since): the
          // device and the base must follow it, or an item removed elsewhere later would look added here and come back.
          // Nothing more goes to Drive, and the stored choice is kept.
          lateOver = readAtWrite;
        }
        const refused = await this.writeDevice(device, merged);
        const at = this.ports.now();
        // A word the device could not take (its list full) is left out of the base: the next sync sees it as Drive's, not as removed here.
        const base2 = refused.size === 0 ? shared : { organization: shared.organization, words: shared.words.filter((w) => !refused.has(w)) };
        await this.saveBase(base2, account, at, lateOver);
        // What this sync put on the device (not a fresh read: a change the person made meanwhile must still sync).
        this.lastDevice = { organization: merged.organization, words: refused.size === 0 ? merged.words : merged.words.filter((w) => !refused.has(w)) };
        if (lateOver) return this.stopped(account);
        this.outcome = { status: 'synced' };
        return;
      }
      this.outcome = { status: 'error', reason: 'other' };
    } catch (error) {
      // No permission is the person's answer only while the account the sync is for is still signed in; signed out,
      // expired or signing in, the adapter has no permission to show either, and that is not a decline. Nor is it one
      // once the sync was turned off (here or in another tab): turning it off stops asking for the permission, so a
      // sign-in after it gives a session without it, and the off stays.
      if (error instanceof PersonalAccessError && !this.signedInAs(account)) return this.stopped(account);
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

  /** A sync that stopped before its end: off elsewhere (the state says off), or not this account's any more (offline until a sign-in syncs). */
  private stopped(account: string): void {
    if (this.record.choice === 'on' && !this.signedInAs(account)) this.outcome = { status: 'offline' };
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
