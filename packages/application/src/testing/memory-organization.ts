import { EMPTY_ORGANIZATION, parseOrganization, sameOrganization, type Organization } from '@core/domain';
import type { OrganizationPort } from '../ports/organization';

/*
 * OrganizationPort in memory (M4g). A MemoryOrganizationDevice is what one
 * browser keeps (the stored record, as JSON-like data); each
 * MemoryOrganization on it is one tab. An update reads, changes and writes in
 * one step (nothing else runs in between, as in one IndexedDB transaction), so
 * two updates in two tabs at once lose neither. A change made in one tab
 * reaches the listeners of every tab on the device after a microtask, as a
 * change from another tab does in a browser. It passes organizationContract
 * like the real adapter (libs/storage-local).
 */
export class MemoryOrganizationDevice {
  /** The stored record as the browser would keep it (structured-clone data); null: none saved. Tests may plant anything here. */
  record: unknown = null;
  readonly tabs = new Set<MemoryOrganization>();
  /** Writes that reached the device, for tests. */
  writes = 0;

  /** Another tab on this device. */
  tab(): MemoryOrganization {
    return new MemoryOrganization(this);
  }

  read(): Organization {
    return this.record === null ? EMPTY_ORGANIZATION : parseOrganization(this.record);
  }

  write(o: Organization): void {
    // Stored as plain data, never the caller's object.
    this.record = JSON.parse(JSON.stringify({ tags: o.tags, tagged: o.tagged, archived: o.archived, trashed: o.trashed, left: o.left })) as unknown;
    this.writes++;
    for (const tab of [...this.tabs]) queueMicrotask(() => tab.notify());
  }
}

export class MemoryOrganization implements OrganizationPort {
  private readonly listeners = new Set<() => void>();

  constructor(readonly device: MemoryOrganizationDevice = new MemoryOrganizationDevice()) {
    device.tabs.add(this);
  }

  load(): Promise<Organization> {
    return Promise.resolve(this.device.read());
  }

  update(change: (current: Organization) => Organization): Promise<Organization> {
    try {
      const current = this.device.read();
      // What a store keeps is what parseOrganization reads back: limits apply on the way in too.
      const next = parseOrganization(change(current));
      if (sameOrganization(current, next)) return Promise.resolve(current);
      this.device.write(next);
      return Promise.resolve(this.device.read());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Called by the device. */
  notify(): void {
    for (const l of [...this.listeners]) l();
  }
}
