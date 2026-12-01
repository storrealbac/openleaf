// One person's arrangement of their project list (M4g): tags, archived and
// trashed, by project key (@core/domain project-list). Kept on this device
// (libs/storage-local, IndexedDB, a database of its own); never in a project's
// document or its Drive file, so a collaborator never sees it and no request to
// Drive is made for it.
//
// load() and update() hand back what parseOrganization (@core/domain) makes of
// the stored record: a record it cannot read loads as EMPTY_ORGANIZATION, and
// the limits of tags and keys hold. update() runs `change` on the current value
// and writes the result in one step, against another tab as well (two updates
// at once, in two tabs, lose neither). A change that returns its argument (the
// edits of @core/domain do when nothing changes), or a value equal to it
// (sameOrganization), writes nothing and fires nothing.
import type { Organization } from '@core/domain';

export interface OrganizationPort {                        // this person's arrangement, on this device
  load(): Promise<Organization>;                           // EMPTY_ORGANIZATION when none was saved; a record it cannot read loads as empty
  update(change: (current: Organization) => Organization): Promise<Organization>;   // read, change and write as one step, also against another tab
  onChange(listener: () => void): () => void;              // also for a change made in another tab
}
