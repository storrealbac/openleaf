export type ShareStage = 'not-in-drive' | 'signed-out' | 'offline' | 'ready';

/**
 * Which body the Share dialog shows. A project is "not in Drive" until it has a file there, and
 * that includes its first upload: the sync state says "syncing" from the first moment, and asking
 * who the file is shared with before the file exists took the page down (live site, 2026-11-30).
 */
export function shareStage(o: { linked: boolean; signedIn: boolean; online: boolean }): ShareStage {
  return !o.linked ? 'not-in-drive' : !o.signedIn ? 'signed-out' : !o.online ? 'offline' : 'ready';
}
