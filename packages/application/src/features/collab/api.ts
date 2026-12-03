import type { ProjectRole } from '../../shared/roles';

export interface CollabPeer { id: string; name: string; color: string; role: ProjectRole; path: string | null }
export type CollabState =
  | { status: 'off' }
  | { status: 'connecting' }
  | { status: 'live'; relaysOpen: number; relayCount: number; peers: readonly CollabPeer[]; saver: 'me' | 'peer' | 'none' }
  | { status: 'unreachable'; reason: 'no-relay' | 'room-full' }
  | { status: 'access-lost' };

export { CLOSE_ANSWER_MS, SessionSharing } from './session-sharing';
