// Live collaboration in the compositions: the relays a page's rooms use, and how
// it shares Drive files and asks Google to approve a file shared with the user.
//
// Configuration (app/config.ts reads it once, from apps/web/.env.local (gitignored)
// or the build's environment):
// - VITE_RELAY_URLS: wss:// base URLs of the relays, comma separated (ws:// too in
//   a development or test build). Unset or empty: no collaboration. The Share
//   control is hidden and no socket is ever opened. Anything else that does not
//   parse (not an address, another scheme, a path, a query, a user name, a blank
//   or repeated entry) is a ConfigError: a build stops on it; a page that has it
//   anyway opens no socket at all, not even to the valid entries, hides Share and
//   writes the error once to the console; /selftest shows it on the relay row.
// - In an end-to-end run with the Drive simulator (drive.ts), the relays are
//   window.__collabRelays and nothing else: the build's list is never a second choice.
// - VITE_GOOGLE_API_KEY and VITE_GOOGLE_APP_ID: the browser API key and the
//   Cloud project number, for Google Picker only. Without them sharing still
//   works for the owner, but someone a file was shared with cannot approve it
//   here: the join page explains opening it from Google Drive's "Open with".
//
// Collaboration needs Google Drive (the room key lives in the project file), so
// without Drive the relays are not used either.
import { SharingUnavailableError, type CollabTransportPort, type SharingPort } from '@core/application';
import { createDriveSharing, type DriveSharingOptions } from '@lib/storage-gdrive';
import { createRelayTransport, type SocketClass } from '@lib/transport-relay';
import { ConfigError, parseTestRelays, reportConfigError, type RelaySetting } from '../config';
import { inertTransport } from './collab-inert';
import type { CollabServices } from './services';

/**
 * The relays a page's rooms use. With the Drive simulator (an end-to-end run), only the ones the
 * page named in window.__collabRelays; otherwise the build's.
 */
export function pageRelays({ simulator, collabRelays, build }: { simulator: boolean; collabRelays: unknown; build: RelaySetting }): RelaySetting {
  return simulator ? parseTestRelays(collabRelays) : build;
}

export interface RelayTransportChoice {
  /** The WebSocket class, for tests that count the sockets made. Default: the browser's. */
  webSocket?: SocketClass;
}

/**
 * The transport for these relays; the inert one (no socket, ever) when there is none. A
 * ConfigError is written once and gives the inert transport too: no relay of a list that does
 * not parse is contacted.
 */
export function relayTransport(relays: RelaySetting, { webSocket }: RelayTransportChoice = {}): CollabTransportPort {
  if (relays instanceof ConfigError) {
    reportConfigError(relays);
    return inertTransport;
  }
  if (relays.kind === 'absent') return inertTransport;
  return createRelayTransport({ relays: relays.urls, ...(webSocket ? { webSocket } : {}) });
}

/** `<origin>/join#<file id>`: the id is in the fragment, so it never reaches a server log. */
export function shareLink(origin: string, remoteId: string): string {
  return `${origin}/join#${remoteId}`;
}

/** What the screens need for collaboration, or null when it is not available on this page. */
export function collabServices(driveEnabled: boolean, transport: CollabTransportPort): CollabServices | null {
  if (!driveEnabled || transport.relayCount === 0) return null;
  return {
    relayCount: transport.relayCount,
    shareLink: (remoteId) => shareLink(typeof location === 'undefined' ? '' : location.origin, remoteId),
  };
}

/**
 * Drive sharing for a real Google sign-in. Without an API key and app id the
 * Picker cannot be shown, so requestAccess rejects as when it cannot load.
 */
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
