// Collaboration stand-ins that do nothing, for a page without collaboration (no
// relay or no Google client id configured, or a relay list that is a ConfigError:
// collab.ts), the self-test page and the stories: a
// transport with no relay (the core opens no socket) and a sharing port that
// refuses every call.
import { SharingUnavailableError, type CollabTransportPort, type Room, type SharingPort } from '@core/application';

const silentRoom: Room = {
  send() {},
  status: () => [],
  leave() {},
};

/** relayCount 0: no relay configured. join() returns a room that never opens and does nothing. */
export const inertTransport: CollabTransportPort = {
  relayCount: 0,
  maxFrameBytes: 262_144,
  maxFramesPerSecond: 50,
  join: () => silentRoom,
};

const refuse = (): Promise<never> => Promise.reject(new SharingUnavailableError('sharing is not configured in this build'));

/** Every call rejects with SharingUnavailableError. */
export const inertSharing: SharingPort = {
  people: refuse,
  invite: refuse,
  setRole: refuse,
  remove: refuse,
  requestAccess: refuse,
};

/** Both, to spread into a Ports object. */
export function inertCollab(): { transport: CollabTransportPort; sharing: SharingPort } {
  return { transport: inertTransport, sharing: inertSharing };
}
