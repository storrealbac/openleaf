import { SharingUnavailableError, type CollabTransportPort, type Room, type SharingPort } from '@core/application';

const silentRoom: Room = {
  send() {},
  status: () => [],
  leave() {},
};

export const inertTransport: CollabTransportPort = {
  relayCount: 0,
  maxFrameBytes: 262_144,
  maxFramesPerSecond: 50,
  join: () => silentRoom,
};

const refuse = (): Promise<never> => Promise.reject(new SharingUnavailableError('sharing is not configured in this build'));

export const inertSharing: SharingPort = {
  people: refuse,
  invite: refuse,
  setRole: refuse,
  remove: refuse,
  requestAccess: refuse,
};

export function inertCollab(): { transport: CollabTransportPort; sharing: SharingPort } {
  return { transport: inertTransport, sharing: inertSharing };
}
