// A frame may arrive once per relay, so up to `relayCount` times. `onStatus` is
// called on every change; a relay going to `open` is the session's cue to resync.
export interface RelayStatus { url: string; state: 'connecting' | 'open' | 'waiting' | 'refused' }   // refused: the relay closed with "room full" or "too many from this address"
export interface RoomHandlers { onFrame(frame: Uint8Array): void; onStatus(relays: readonly RelayStatus[]): void }
export interface Room {
  /** Sends to every relay that is open. A frame sent while none is open is dropped: the session resyncs when one opens. Never echoed back. */
  send(frame: Uint8Array): void;
  status(): readonly RelayStatus[];
  leave(): void;   // closes every socket; no handler is called afterwards
}
export interface CollabTransportPort {
  readonly relayCount: number;           // 0: collaboration is not configured
  readonly maxFrameBytes: number;
  readonly maxFramesPerSecond: number;   // what one socket may send; the session stays under half of it
  join(roomId: string, handlers: RoomHandlers): Room;
}
