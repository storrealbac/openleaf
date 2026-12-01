import type { ProjectSession } from '@core/application';

/**
 * Whether the page asks before it closes. For every project, in Drive or not: from a save that this browser refused until
 * one is stored (the page has said that only it holds the changes; a save tried again meanwhile may be refused too),
 * never merely because one is due or running (the save as the page goes stores it). With Drive, also while something of
 * the project is not in it yet (an edit, also one not saved here yet; what another session left to upload) or is being
 * uploaded. Asked when the page is about to go, not derived from the states shown: a check for other devices' changes
 * that failed (offline, the sign-in ended) with nothing to upload does not ask, and an upload on its way does. That part
 * is never for a project only on this device, one whose Drive file is gone (nothing can be uploaded to it; it stays in
 * this browser) or one this account can only view.
 */
export function asksBeforeClose(session: Pick<ProjectSession, 'hasRefusedSave' | 'hasUnsynced'>, driveOn: boolean): boolean {
  return session.hasRefusedSave() || (driveOn && session.hasUnsynced());
}
