export type ShareStage = 'not-in-drive' | 'signed-out' | 'offline' | 'ready';

export function shareStage(o: { linked: boolean; signedIn: boolean; online: boolean }): ShareStage {
  return !o.linked ? 'not-in-drive' : !o.signedIn ? 'signed-out' : !o.online ? 'offline' : 'ready';
}
