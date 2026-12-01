import type { ProjectSession } from '@core/application';

/**
 * Whether the page asks before it closes: something of the project is not in Google Drive yet (an edit, also one not
 * saved here yet; what another session left to upload) or is being uploaded. Asked when the page is about to go, not
 * derived from the states shown: a check for other devices' changes that failed (offline, the sign-in ended) with
 * nothing to upload does not ask, and an upload on its way does. Never for a project only on this device, one whose
 * Drive file is gone (nothing can be uploaded to it; it stays in this browser) or one this account can only view.
 */
export function asksBeforeClose(session: Pick<ProjectSession, 'hasUnsynced'>, driveOn: boolean): boolean {
  return driveOn && session.hasUnsynced();
}
