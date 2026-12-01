import { EMPTY_ORGANIZATION, parseOrganization, sameOrganization, type Organization } from '@core/domain';
import type { OrganizationPort } from '../organization-port';

export class MemoryOrganizationDevice {
  record: unknown = null;
  readonly tabs = new Set<MemoryOrganization>();
  writes = 0;

  tab(): MemoryOrganization {
    return new MemoryOrganization(this);
  }

  read(): Organization {
    return this.record === null ? EMPTY_ORGANIZATION : parseOrganization(this.record);
  }

  write(o: Organization): void {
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

  notify(): void {
    for (const l of [...this.listeners]) l();
  }
}
