import type { SaveState, SyncState } from '@core/application';

/**
 * A linked project has changes that are not in Google Drive yet: an edit not saved
 * here yet, or a state that says Drive does not have the latest (pending, offline,
 * waiting for a sign-in, or an upload that failed). A run in progress with
 * everything saved (a check for other devices' changes) does not count, nor a
 * project only on this device, nor one whose Drive file is gone (nothing can be
 * uploaded to it; it stays in this browser).
 */
export function hasChangesNotInDrive(save: SaveState, sync: SyncState): boolean {
  switch (sync.status) {
    case 'local-only':
      return false;
    case 'synced':
    case 'syncing':
      return save.status !== 'saved';
    case 'error':
      return sync.reason !== 'remote-gone';
    case 'pending':
    case 'offline':
    case 'needs-sign-in':
      return true;
  }
}
