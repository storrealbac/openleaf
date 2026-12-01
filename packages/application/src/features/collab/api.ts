// What the live collaboration slice shows the rest of the application: the session's collaboration state and its
// peers, and the members of Ports the collaboration and the sharing use. @core/application re-exports CollabState and
// CollabPeer from src/index.ts.
import type { CryptoPort } from '../../shared/ports/crypto';
import type { ProjectRole } from '../../shared/roles';
import type { CollabTransportPort } from './collab-transport-port';
import type { SharingPort } from './sharing-port';

export interface CollabPeer { id: string; name: string; color: string; role: ProjectRole; path: string | null }
export type CollabState =
  | { status: 'off' }                                              // sharing is not turned on, or no relay is configured
  | { status: 'connecting' }
  | { status: 'live'; relaysOpen: number; relayCount: number; peers: readonly CollabPeer[]; saver: 'me' | 'peer' | 'none' }
  | { status: 'unreachable'; reason: 'no-relay' | 'room-full' }    // editing and Drive saves go on alone
  | { status: 'access-lost' };                                     // the room moved and this account can no longer read the file

/**
 * The members of the composition's Ports (src/index.ts) the live collaboration and the sharing use: the same shapes,
 * required as there. The session hands crypto, transport and now to CollabSession (collab.ts) through its CollabHost,
 * and calls sharing itself.
 */
export interface CollabPorts {
  crypto: CryptoPort;
  transport: CollabTransportPort;
  sharing: SharingPort;
  now(): number;
}
