// Live collaboration in the compositions: the relays a page's rooms use, and how
// it shares Drive files and asks Google to approve a file shared with the user.
//
// Configuration, from apps/web/.env.local (gitignored) or the build's environment:
// - VITE_RELAY_URLS: ws:// or wss:// base URLs of the relays, comma separated.
//   Unset or empty: no collaboration. The Share control is hidden and no socket
//   is ever opened.
// - VITE_GOOGLE_API_KEY and VITE_GOOGLE_APP_ID: the browser API key and the
//   Cloud project number, for Google Picker only. Without them sharing still
//   works for the owner, but someone a file was shared with cannot approve it
//   here: the join page explains opening it from Google Drive's "Open with".
//
// Collaboration needs Google Drive (the room key lives in the project file), so
// without Drive the relays are not used either.
import { SharingUnavailableError, type CollabTransportPort, type SharingPort } from '@core/application';
import { createDriveSharing, type DriveSharingOptions } from '@lib/storage-gdrive';
import { createRelayTransport } from '@lib/transport-relay';
import { inertTransport } from './collab-inert';
import type { CollabServices } from './services';

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** The relay base URLs of a comma-separated list: ws:// or wss:// only, each once; anything else is left out. */
export function relayUrlsFrom(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const out: string[] = [];
  for (const part of value.split(',')) {
    const raw = part.trim().replace(/\/+$/, '');
    if (raw === '') continue;
    try {
      const url = new URL(raw);
      if ((url.protocol === 'ws:' || url.protocol === 'wss:') && !out.includes(raw)) out.push(raw);
    } catch {
      // Not a URL: left out (the self-test lists what is configured).
    }
  }
  return out;
}

/** The relays of this build. */
export const RELAY_URLS: readonly string[] = relayUrlsFrom(import.meta.env['VITE_RELAY_URLS']);

/** The browser API key for Google Picker. Not a secret, but never logged. */
export const GOOGLE_API_KEY: string | null = nonEmpty(import.meta.env['VITE_GOOGLE_API_KEY']);

/** The Google Cloud project number, for Google Picker. */
export const GOOGLE_APP_ID: string | null = nonEmpty(import.meta.env['VITE_GOOGLE_APP_ID']);

/** The transport for these relays; the inert one (no socket, ever) when there is none. */
export function relayTransport(relays: readonly string[]): CollabTransportPort {
  return relays.length === 0 ? inertTransport : createRelayTransport({ relays });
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
export function googleSharing(auth: DriveSharingOptions['auth']): SharingPort {
  if (GOOGLE_API_KEY && GOOGLE_APP_ID) return createDriveSharing({ auth, apiKey: GOOGLE_API_KEY, appId: GOOGLE_APP_ID });
  const sharing = createDriveSharing({ auth, apiKey: '', appId: '' });
  return {
    people: (remoteId) => sharing.people(remoteId),
    invite: (remoteId, email, role) => sharing.invite(remoteId, email, role),
    setRole: (remoteId, personId, role) => sharing.setRole(remoteId, personId, role),
    remove: (remoteId, personId) => sharing.remove(remoteId, personId),
    requestAccess: () => Promise.reject(new SharingUnavailableError('requestAccess: Google Picker is not configured in this build')),
  };
}
