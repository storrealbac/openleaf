export interface RelayStatus { url: string; state: 'connecting' | 'open' | 'waiting' | 'refused' }
export interface RoomHandlers { onFrame(frame: Uint8Array): void; onStatus(relays: readonly RelayStatus[]): void }
export interface Room {
  send(frame: Uint8Array): void;
  status(): readonly RelayStatus[];
  leave(): void;
}
export interface CollabTransportPort {
  readonly relayCount: number;
  readonly maxFrameBytes: number;
  readonly maxFramesPerSecond: number;
  join(roomId: string, handlers: RoomHandlers): Room;
}
