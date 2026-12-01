import { describe, expect, it } from 'vitest';
import {
  EMPTY_ORGANIZATION,
  MAX_TAGS,
  TAG_COLORS,
  withProjectsArchived,
  withProjectsTagged,
  withProjectsTrashed,
  withTag,
  withoutTag,
  type Organization,
} from '@core/domain';
import type { OrganizationPort } from '../../ports/organization';
import { registrar, type ContractOptions } from '../../shared/testing/contracts/helpers';

/** What organizationContract needs: a port on a device that holds nothing, another tab (or a reload) on the same device, and a way to plant a record. */
export interface OrganizationHarness {
  organization: OrganizationPort;
  /** Another tab on the same device, or the same page reloaded. */
  make(): OrganizationPort;
  /** Stores `value` as the device's record, bypassing the port (a record written by an older or broken version, or by hand). */
  plant(value: unknown): void | Promise<void>;
}

const C = {
  empty: 'a new device loads EMPTY_ORGANIZATION',
  update: 'update runs the change on the current value, stores and returns the result; load and a reload read it back',
  same: 'a change that returns its argument writes nothing and fires nothing',
  tabs: 'two tabs: an update in one is seen by the other, and two updates at once (one per tab) lose neither',
  change: 'onChange fires in this tab and in another for a real change, once; its unsubscribe works',
  unreadable: 'a record it cannot read loads as empty, and a record partly wrong loads with what is right (parseOrganization)',
  limits: 'the limits hold on the way in: a change that returns more tags than MAX_TAGS stores MAX_TAGS',
  failed: 'a change that throws rejects with that error and stores nothing',
  odd: 'keys such as __proto__ are stored and read back as ordinary keys',
} as const;

/** The case names of organizationContract, for `expectedFailures`. */
export const ORGANIZATION_CASES: readonly string[] = Object.values(C);

const RED = TAG_COLORS[1] ?? '';

const settle = (ms = 50): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits (real time, up to a second) until `done` holds. */
async function until(done: () => boolean): Promise<void> {
  for (let k = 0; k < 100 && !done(); k++) await settle(10);
}

function sample(): Organization {
  let o = withTag(EMPTY_ORGANIZATION, { name: 'Thesis', color: RED }, 't1');
  o = withTag(o, { name: 'Teaching', color: TAG_COLORS[2] ?? RED }, 't2');
  o = withProjectsTagged(o, ['local:a', 'remote:F1'], 't1', true);
  o = withProjectsTagged(o, ['remote:F1'], 't2', true);
  o = withProjectsArchived(o, ['remote:F2'], true);
  return withProjectsTrashed(o, ['local:b'], true);
}

/** Registers the OrganizationPort contract. `factory` gives a fresh device for each test. Real timers throughout. */
export function organizationContract(factory: () => OrganizationHarness | Promise<OrganizationHarness>, options?: ContractOptions): void {
  describe('OrganizationPort contract', () => {
    const test = registrar(it, options, ORGANIZATION_CASES);

    test(C.empty, async () => {
      const h = await factory();
      expect(await h.organization.load()).toEqual(EMPTY_ORGANIZATION);
    });

    test(C.update, async () => {
      const h = await factory();
      const seen: Organization[] = [];
      const result = await h.organization.update((current) => {
        seen.push(current);
        return sample();
      });
      expect(seen).toEqual([EMPTY_ORGANIZATION]);
      expect(result).toEqual(sample());
      expect(await h.organization.load()).toEqual(sample());
      expect(await h.make().load()).toEqual(sample());
      const next = await h.organization.update((o) => withoutTag(o, 't1'));
      expect(next.tags.map((t) => t.id)).toEqual(['t2']);
      expect(next.tagged).toEqual({ 'remote:F1': ['t2'] });
      expect(await h.make().load()).toEqual(next);
    });

    test(C.same, async () => {
      const h = await factory();
      await h.organization.update(() => sample());
      await settle();
      let fired = 0;
      h.organization.onChange(() => fired++);
      h.make().onChange(() => fired++);
      const back = await h.organization.update((o) => o);
      expect(back).toEqual(sample());
      await h.organization.update((o) => withProjectsArchived(o, ['remote:F2'], true));
      await settle();
      expect(fired).toBe(0);
    });

    test(C.tabs, async () => {
      const h = await factory();
      const other = h.make();
      await h.organization.update((o) => withTag(o, { name: 'One', color: RED }, 'one'));
      expect((await other.load()).tags.map((t) => t.name)).toEqual(['One']);
      await Promise.all([
        h.organization.update((o) => withTag(o, { name: 'Two', color: RED }, 'two')),
        other.update((o) => withTag(o, { name: 'Three', color: RED }, 'three')),
        h.organization.update((o) => withProjectsArchived(o, ['local:x'], true)),
        other.update((o) => withProjectsTrashed(o, ['local:y'], true)),
      ]);
      for (const tab of [h.organization, other, h.make()]) {
        const o = await tab.load();
        expect(o.tags.map((t) => t.name).sort()).toEqual(['One', 'Three', 'Two']);
        expect(o.archived).toEqual(['local:x']);
        expect(o.trashed).toEqual(['local:y']);
      }
    });

    test(C.change, async () => {
      const h = await factory();
      const other = h.make();
      let here = 0;
      let there = 0;
      const offHere = h.organization.onChange(() => here++);
      other.onChange(() => there++);
      await h.organization.update((o) => withTag(o, { name: 'A', color: RED }, 'a'));
      await until(() => here >= 1 && there >= 1);
      await settle();
      expect([here, there]).toEqual([1, 1]);
      await other.update((o) => withProjectsTagged(o, ['local:p'], 'a', true));
      await until(() => here >= 2 && there >= 2);
      await settle();
      expect([here, there]).toEqual([2, 2]);
      offHere();
      await other.update((o) => withoutTag(o, 'a'));
      await until(() => there >= 3);
      await settle();
      expect([here, there]).toEqual([2, 3]);
    });

    test(C.unreadable, async () => {
      for (const junk of ['not an object', 42, [1, 2], { tags: 'no', tagged: 7 }]) {
        const h = await factory();
        await h.plant(junk);
        expect(await h.organization.load(), JSON.stringify(junk)).toEqual(EMPTY_ORGANIZATION);
      }
      const h = await factory();
      await h.plant({ tags: [{ id: 't1', name: 'Kept', color: RED }, { id: 't2', name: '', color: RED }], tagged: { 'local:a': ['t1', 't2'] }, archived: ['local:z', 5], trashed: [] });
      expect(await h.organization.load()).toEqual({ tags: [{ id: 't1', name: 'Kept', color: RED }], tagged: { 'local:a': ['t1'] }, archived: ['local:z'], trashed: [], left: [] });
      // And an update starts from what was read.
      const next = await h.organization.update((o) => withProjectsTrashed(o, ['local:z'], true));
      expect(next.archived).toEqual([]);
      expect(next.trashed).toEqual(['local:z']);
    });

    test(C.limits, async () => {
      const h = await factory();
      const tags = Array.from({ length: MAX_TAGS + 10 }, (_, i) => ({ id: `t${i}`, name: `Tag ${i}`, color: RED }));
      const stored = await h.organization.update((o) => ({ ...o, tags }));
      expect(stored.tags).toHaveLength(MAX_TAGS);
      expect((await h.make().load()).tags).toHaveLength(MAX_TAGS);
    });

    test(C.failed, async () => {
      const h = await factory();
      await h.organization.update(() => sample());
      const boom = new Error('boom');
      await expect(
        h.organization.update(() => {
          throw boom;
        }),
      ).rejects.toBe(boom);
      expect(await h.make().load()).toEqual(sample());
    });

    test(C.odd, async () => {
      const h = await factory();
      const o = await h.organization.update((cur) => withProjectsTagged(withTag(cur, { name: 'X', color: RED }, 'x'), ['__proto__', 'constructor', 'local:hasOwnProperty'], 'x', true));
      const loaded = await h.make().load();
      expect(loaded).toEqual(o);
      expect(Object.keys(loaded.tagged).sort()).toEqual(['__proto__', 'constructor', 'local:hasOwnProperty']);
      expect(Object.getPrototypeOf(loaded.tagged)).toBe(Object.prototype);
    });
  });
}
