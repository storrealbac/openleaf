import { describe, expect, it } from 'vitest';
import { RemoteAuthError, RemoteNetworkError, RemoteNotFoundError } from '../../../shared/ports/remote-store';
import { SharingDeniedError, SharingUnavailableError, type SharePerson, type ShareRole, type SharingPort } from '../sharing-port';
import { registrar, type ContractOptions } from '../../../shared/testing/contracts/helpers';

/**
 * What the sharing suite needs beyond the port: files in known states, a way
 * to script the provider's file chooser, and failures. For the Drive adapter,
 * the Drive simulator and a Picker stand-in do it.
 */
export interface SharingHarness {
  sharing: SharingPort;
  /** This account's email. */
  email: string;
  /** A file this account owns, shared with nobody yet. */
  ownedFile(): string | Promise<string>;
  /** A file another account owns and shared with this account as `role`. */
  sharedWithMe(role: ShareRole): string | Promise<string>;
  /** A remote id that names no file this account can see. */
  missingFile(): string | Promise<string>;
  /** What the next file chooser that requestAccess opens does: the user approves, the user closes it, it cannot load, or it stays open. */
  nextChooser(outcome: 'grant' | 'cancel' | 'unavailable' | 'hold'): void | Promise<void>;
  /** Every later call fails until `failWith(null)`: 'auth' — no valid token; 'network' — the request does not get through. */
  failWith(failure: 'auth' | 'network' | null): void | Promise<void>;
}

const C = {
  owner: 'a file this account owns lists this account alone, as owner',
  invite: 'invite adds a person with the email and role, and people lists them',
  setRole: 'setRole changes a role and returns the person',
  remove: 'remove takes a person off and leaves the others',
  ownerFixed: 'the owner cannot be removed or given another role',
  sharedList: 'a file shared with this account lists its owner and this account with its role',
  viewerDenied: 'a viewer may not invite or remove anyone: SharingDeniedError, nothing changes',
  unknownPerson: 'an unknown person id is not found',
  missing: 'a missing file is not found',
  failures: 'a rejected token and a lost connection reject with RemoteAuthError and RemoteNetworkError',
  chooser: 'requestAccess: granted, cancelled, or SharingUnavailableError when the chooser cannot load',
  giveUp: 'requestAccess: its signal closes a chooser that stays open, and answers cancelled',
  copies: 'answers are copies',
} as const;

/** Every case of the suite, for `expectedFailures`. */
export const SHARING_CASES: readonly string[] = Object.values(C);

const BOB = 'bob@example.test';
const CY = 'cy@example.test';

/** Email and role, after checking the other fields' types: a provider may or may not know a person's name. */
function shape(p: SharePerson): { email: string | null; role: SharePerson['role'] } {
  expect(typeof p.id).toBe('string');
  expect(p.name === null || typeof p.name === 'string').toBe(true);
  return { email: p.email, role: p.role };
}

const byEmail = (people: readonly SharePerson[]) =>
  people.map((p) => ({ email: p.email, role: p.role })).sort((a, b) => ((a.email ?? '') < (b.email ?? '') ? -1 : 1));

/**
 * Registers the SharingPort contract. Every SharingPort adapter must pass it.
 * `factory` is called once per test and must return a harness for a signed-in
 * account with a working chooser and no failure set.
 */
export function sharingContract(factory: () => SharingHarness | Promise<SharingHarness>, options?: ContractOptions): void {
  describe('SharingPort contract', () => {
    const test = registrar(it, options, SHARING_CASES);

    test(C.owner, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      const people = await h.sharing.people(id);
      expect(people).toHaveLength(1);
      const [owner] = people;
      expect(owner && shape(owner)).toEqual({ email: h.email, role: 'owner' });
      expect(owner?.id).not.toBe('');
    });

    test(C.invite, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      const bob = await h.sharing.invite(id, BOB, 'editor');
      expect(shape(bob)).toEqual({ email: BOB, role: 'editor' });
      expect(bob.id).not.toBe('');
      const cy = await h.sharing.invite(id, CY, 'viewer');
      expect(cy.role).toBe('viewer');
      expect(cy.id).not.toBe(bob.id);
      expect(byEmail(await h.sharing.people(id))).toEqual(byEmail([
        { id: '', email: h.email, name: null, role: 'owner' },
        { id: '', email: BOB, name: null, role: 'editor' },
        { id: '', email: CY, name: null, role: 'viewer' },
      ]));
      const listed = (await h.sharing.people(id)).find((p) => p.email === BOB);
      expect(listed?.id).toBe(bob.id);
    });

    test(C.setRole, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      const bob = await h.sharing.invite(id, BOB, 'viewer');
      const changed = await h.sharing.setRole(id, bob.id, 'editor');
      expect(changed).toEqual({ ...bob, name: changed.name, role: 'editor' });
      expect((await h.sharing.people(id)).find((p) => p.id === bob.id)?.role).toBe('editor');
      expect((await h.sharing.setRole(id, bob.id, 'viewer')).role).toBe('viewer');
      expect((await h.sharing.people(id)).find((p) => p.id === bob.id)?.role).toBe('viewer');
    });

    test(C.remove, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      const bob = await h.sharing.invite(id, BOB, 'editor');
      await h.sharing.invite(id, CY, 'viewer');
      await expect(h.sharing.remove(id, bob.id)).resolves.toBeUndefined();
      expect(byEmail(await h.sharing.people(id)).map((p) => p.email)).toEqual([h.email, CY].sort());
    });

    test(C.ownerFixed, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      await h.sharing.invite(id, BOB, 'editor');
      const owner = (await h.sharing.people(id)).find((p) => p.role === 'owner');
      if (!owner) throw new Error('no owner listed');
      await expect(h.sharing.remove(id, owner.id)).rejects.toBeInstanceOf(SharingDeniedError);
      await expect(h.sharing.setRole(id, owner.id, 'viewer')).rejects.toBeInstanceOf(SharingDeniedError);
      expect((await h.sharing.people(id)).find((p) => p.id === owner.id)?.role).toBe('owner');
    });

    test(C.sharedList, async () => {
      const h = await factory();
      for (const role of ['editor', 'viewer'] as const) {
        const id = await h.sharedWithMe(role);
        const people = await h.sharing.people(id);
        expect(people.find((p) => p.email === h.email)?.role, role).toBe(role);
        const owner = people.find((p) => p.role === 'owner');
        expect(owner, role).toBeDefined();
        expect(owner?.email).not.toBe(h.email);
      }
    });

    test(C.viewerDenied, async () => {
      const h = await factory();
      const id = await h.sharedWithMe('viewer');
      const before = byEmail(await h.sharing.people(id));
      await expect(h.sharing.invite(id, BOB, 'editor')).rejects.toBeInstanceOf(SharingDeniedError);
      const owner = (await h.sharing.people(id)).find((p) => p.role === 'owner');
      if (!owner) throw new Error('no owner listed');
      await expect(h.sharing.remove(id, owner.id)).rejects.toBeInstanceOf(SharingDeniedError);
      expect(byEmail(await h.sharing.people(id))).toEqual(before);
    });

    test(C.unknownPerson, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      await expect(h.sharing.setRole(id, 'no-such-person', 'viewer')).rejects.toBeInstanceOf(RemoteNotFoundError);
      await expect(h.sharing.remove(id, 'no-such-person')).rejects.toBeInstanceOf(RemoteNotFoundError);
    });

    test(C.missing, async () => {
      const h = await factory();
      const id = await h.missingFile();
      await expect(h.sharing.people(id)).rejects.toBeInstanceOf(RemoteNotFoundError);
      await expect(h.sharing.invite(id, BOB, 'editor')).rejects.toBeInstanceOf(RemoteNotFoundError);
    });

    test(C.failures, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      await h.failWith('auth');
      await expect(h.sharing.people(id)).rejects.toBeInstanceOf(RemoteAuthError);
      await expect(h.sharing.invite(id, BOB, 'editor')).rejects.toBeInstanceOf(RemoteAuthError);
      await h.failWith('network');
      await expect(h.sharing.people(id)).rejects.toBeInstanceOf(RemoteNetworkError);
      await expect(h.sharing.invite(id, BOB, 'editor')).rejects.toBeInstanceOf(RemoteNetworkError);
      await h.failWith(null);
      // A failed call changed nothing.
      expect(byEmail(await h.sharing.people(id))).toEqual([{ email: h.email, role: 'owner' }]);
    });

    test(C.chooser, async () => {
      const h = await factory();
      const id = await h.sharedWithMe('editor');
      await h.nextChooser('grant');
      await expect(h.sharing.requestAccess(id)).resolves.toBe('granted');
      await h.nextChooser('cancel');
      await expect(h.sharing.requestAccess(id)).resolves.toBe('cancelled');
      await h.nextChooser('unavailable');
      await expect(h.sharing.requestAccess(id)).rejects.toBeInstanceOf(SharingUnavailableError);
    });

    test(C.giveUp, async () => {
      const h = await factory();
      const id = await h.sharedWithMe('editor');
      await h.nextChooser('hold');
      const giveUp = new AbortController();
      let outcome: unknown = 'still open';
      h.sharing.requestAccess(id, giveUp.signal).then(
        (o) => (outcome = o),
        (e: unknown) => (outcome = e),
      );
      // Adapters under test settle on microtasks.
      const settle = async () => {
        for (let i = 0; i < 50; i++) await Promise.resolve();
      };
      await settle();
      expect(outcome).toBe('still open');
      giveUp.abort();
      await settle();
      expect(outcome).toBe('cancelled');
      await h.nextChooser('grant');
      await expect(h.sharing.requestAccess(id)).resolves.toBe('granted');
    });

    test(C.copies, async () => {
      const h = await factory();
      const id = await h.ownedFile();
      const bob = await h.sharing.invite(id, BOB, 'viewer');
      bob.role = 'editor';
      const people = await h.sharing.people(id);
      const listed = people.find((p) => p.email === BOB);
      expect(listed?.role).toBe('viewer');
      if (listed) listed.role = 'editor';
      people.length = 0;
      expect((await h.sharing.people(id)).find((p) => p.email === BOB)?.role).toBe('viewer');
    });
  });
}
