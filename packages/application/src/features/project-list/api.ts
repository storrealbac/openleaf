// What the project list slice shows the rest of the application: the dashboard's list, the members of Ports it uses,
// and the Drive sync's last run that createApp passes it. @core/application re-exports ProjectList from src/index.ts.
import type { ListedProject, Organization } from '@core/domain';
import type { AuthPort } from '../../shared/ports/auth';
import type { RemoteProjectStorePort } from '../../shared/ports/remote-store';
import type { ProjectStoragePorts } from '../../shared/project-storage/types';
import type { FinalSync } from '../drive-sync/api';
import type { OrganizationPort } from './organization-port';

/**
 * The project list (M4g): the device's projects merged with Drive's listing,
 * and this person's arrangement of them (tags, archived, trashed). The rules
 * of the lists, search and sort are visibleProjects and counts in
 * @core/domain; the edits of the arrangement are its with* functions, passed
 * to organize(). See project-list.ts.
 *
 * Keys: 'remote:<Drive file id>' when the project has a Drive file, else
 * 'local:<id>' (projectKey). A project both on the device and in the listing
 * is one entry (localId and remoteId both set); a Drive file not on the device
 * has localId null and opens with openRemoteProject(remoteId) as before. When
 * a device-only project is saved to Drive, its tags and flags move to its new
 * key with it. Owner: null only for a device-only project (yours); a Drive
 * project whose owner neither the listing nor the stored link tells is shown
 * as yours when this account may edit it, else as someone else's, with name ''.
 *
 * The errors of the ports are passed on unchanged; a name that cannot be one
 * is a ProjectNameError, a key that names no project an UnknownProjectError.
 */
export interface ProjectList {
  load(): Promise<{ projects: readonly ListedProject[]; organization: Organization; remote: 'ok' | 'signed-out' | 'offline' | 'error' }>;   // the device's projects merged with Drive's listing
  /** The organization changed (here or in another tab), or a project was added, renamed, removed or saved to Drive through this app. Call load() again. */
  onChange(listener: () => void): () => void;
  organize(change: (current: Organization) => Organization): Promise<void>;
  /** Editors only (else ReadOnlyProjectError). Renames on this device at once (a project in Drive only is fetched first); Drive's copy follows in the background. */
  rename(key: string, name: string): Promise<void>;
  /** "Make a copy": a new device-only project from the files, settings and file links of the original, and nothing else; a viewer may copy. */
  copy(key: string, name: string): Promise<string>;         // the new project's local id
  /**
   * Only for a project in the trash list (else NotInTrashError, nothing touched). Owner or device-only: deleted (its
   * Drive file, if any, to Drive's trash first; if that fails nothing is removed and the error is passed on). Else: left
   * (this device's copy goes, no request to Drive). A project restored meanwhile, in another tab, rejects the same way
   * and keeps its copy on this device; a file that is in Drive's trash by then stays there. A key from before the project was saved to Drive ('local:<id>')
   * names it still; one that names nothing any more is an UnknownProjectError, never 'deleted'. Last, the organization
   * forgets a device-only key, and remembers a left one as left; the key of a project deleted in Drive stays in the
   * trash list (no list shows it here any more), so that another computer with a copy, which shares the organization
   * through the personal sync, keeps it in its trash.
   */
  deleteOrLeave(key: string): Promise<'deleted' | 'left'>;
  /** The project as an export (as ProjectSession.exportZip) and its name (the screen makes the file name); a project in Drive only is downloaded, not stored. */
  exportZip(key: string): Promise<{ name: string; bytes: Uint8Array }>;
}

/** The members of the composition's Ports (src/index.ts) the project list uses: the same shapes, required as there. */
export interface ProjectListPorts extends ProjectStoragePorts {
  organization: OrganizationPort;
  remote: RemoteProjectStorePort;
  auth: AuthPort;
}

/**
 * The Drive sync's one last run for a project changed outside an editor (a rename): runFinalSync of the Drive sync,
 * bound to the app's ports by createApp, so the list does not depend on the sync's module. Never rejects.
 */
export type FinalDriveSync = (last: FinalSync) => Promise<void>;
