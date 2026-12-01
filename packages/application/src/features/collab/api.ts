import type { CryptoPort } from '../../shared/ports/crypto';
import type { ProjectRole } from '../../shared/roles';
import type { CollabTransportPort } from './collab-transport-port';
import type { SharingPort } from './sharing-port';

export interface CollabPeer { id: string; name: string; color: string; role: ProjectRole; path: string | null }
export type CollabState =
  | { status: 'off' }
  | { status: 'connecting' }
  | { status: 'live'; relaysOpen: number; relayCount: number; peers: readonly CollabPeer[]; saver: 'me' | 'peer' | 'none' }
  | { status: 'unreachable'; reason: 'no-relay' | 'room-full' }
  | { status: 'access-lost' };

export interface CollabPorts {
  crypto: CryptoPort;
  transport: CollabTransportPort;
  sharing: SharingPort;
  now(): number;
}
