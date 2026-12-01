import type { Organization } from '@core/domain';

export interface OrganizationPort {
  load(): Promise<Organization>;
  update(change: (current: Organization) => Organization): Promise<Organization>;
  onChange(listener: () => void): () => void;
}
