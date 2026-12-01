import { SharingUnavailableError, type CollabTransportPort, type SharingPort } from '@core/application';
import { createDriveSharing, type DriveSharingOptions } from '@lib/storage-gdrive';
import { createRelayTransport, type SocketClass } from '@lib/transport-relay';
import { ConfigError, parseTestRelays, reportConfigError, type RelaySetting } from '../config';
import { inertTransport } from './collab-inert';
import type { CollabServices } from './services';

export function pageRelays({ simulator, collabRelays, build }: { simulator: boolean; collabRelays: unknown; build: RelaySetting }): RelaySetting {
  return simulator ? parseTestRelays(collabRelays) : build;
}

export interface RelayTransportChoice {
  webSocket?: SocketClass;
}

export function relayTransport(relays: RelaySetting, { webSocket }: RelayTransportChoice = {}): CollabTransportPort {
  if (relays instanceof ConfigError) {
    reportConfigError(relays);
    return inertTransport;
  }
  if (relays.kind === 'absent') return inertTransport;
  return createRelayTransport({ relays: relays.urls, ...(webSocket ? { webSocket } : {}) });
}

export function shareLink(origin: string, remoteId: string): string {
  return `${origin}/join#${remoteId}`;
}

export function collabServices(driveEnabled: boolean, transport: CollabTransportPort): CollabServices | null {
  if (!driveEnabled || transport.relayCount === 0) return null;
  return {
    relayCount: transport.relayCount,
    shareLink: (remoteId) => shareLink(typeof location === 'undefined' ? '' : location.origin, remoteId),
  };
}

export function googleSharing(auth: DriveSharingOptions['auth'], picker: { apiKey: string | null; appId: string | null }): SharingPort {
  if (picker.apiKey && picker.appId) return createDriveSharing({ auth, apiKey: picker.apiKey, appId: picker.appId });
  const sharing = createDriveSharing({ auth, apiKey: '', appId: '' });
  return {
    people: (remoteId) => sharing.people(remoteId),
    invite: (remoteId, email, role) => sharing.invite(remoteId, email, role),
    setRole: (remoteId, personId, role) => sharing.setRole(remoteId, personId, role),
    remove: (remoteId, personId) => sharing.remove(remoteId, personId),
    requestAccess: () => Promise.reject(new SharingUnavailableError('requestAccess: Google Picker is not configured in this build')),
  };
}
