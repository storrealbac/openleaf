// Connects the relay contract suite to the Worker under test. Inside the Workers test
// runtime there is no listening port: requests reach the Worker through
// `exports.default.fetch()`. So the relay's URLs use a made-up host, and two adapters
// route them: a WebSocket class that opens its socket with an upgrade request, and a
// `fetch` that sends that host's plain HTTP requests to the Worker.
// https://developers.cloudflare.com/workers/testing/vitest-integration/test-apis/
import { exports } from 'cloudflare:workers';
import type { RelayUnderTest } from '@core/relay-core/testing';

export const RELAY_HOST = 'relay.test';
export const RELAY_ORIGIN = 'http://localhost:5200';

function event(type: string, fields: Record<string, unknown> = {}): Event {
  return Object.assign(new Event(type), fields);
}

/** The client end of a socket to the Worker, behaving like a standard WebSocket. */
export class WorkerWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  binaryType: 'arraybuffer' | 'blob' = 'arraybuffer';
  readyState = WorkerWebSocket.CONNECTING;
  private socket: WebSocket | null = null;

  constructor(url: string, init?: { headers?: Record<string, string> }) {
    super();
    const target = new URL(url);
    target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:';
    exports.default
      .fetch(target.toString(), { headers: { ...init?.headers, Upgrade: 'websocket' } })
      .then((response) => {
        const socket = response.webSocket;
        if (response.status !== 101 || !socket) {
          // What a browser sees when an upgrade is refused: an error, then close 1006.
          this.readyState = WorkerWebSocket.CLOSED;
          this.dispatchEvent(event('error'));
          this.dispatchEvent(event('close', { code: 1006, reason: '', wasClean: false }));
          return;
        }
        // From compatibility date 2026-03-17 a Worker's WebSocket delivers binary frames as Blob
        // unless binaryType is assigned before accept(); a test that checks
        // `instanceof ArrayBuffer` would then drop every frame without a word.
        // https://developers.cloudflare.com/changelog/post/2026-04-21-websocket-standard-binary-type/
        socket.binaryType = this.binaryType;
        socket.accept();
        this.socket = socket;
        this.readyState = WorkerWebSocket.OPEN;
        socket.addEventListener('message', (message) => this.dispatchEvent(event('message', { data: message.data })));
        socket.addEventListener('close', (close) => {
          this.readyState = WorkerWebSocket.CLOSED;
          this.dispatchEvent(event('close', { code: close.code, reason: close.reason, wasClean: close.wasClean }));
        });
        socket.addEventListener('error', () => this.dispatchEvent(event('error')));
        this.dispatchEvent(event('open'));
      })
      .catch(() => {
        this.readyState = WorkerWebSocket.CLOSED;
        this.dispatchEvent(event('error'));
        this.dispatchEvent(event('close', { code: 1006, reason: '', wasClean: false }));
      });
  }

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    if (!this.socket) throw new Error('WebSocket is not open');
    this.socket.send(data);
  }

  close(code?: number, reason?: string): void {
    if (this.readyState === WorkerWebSocket.CLOSED) return;
    this.readyState = WorkerWebSocket.CLOSING;
    this.socket?.close(code, reason);
  }
}

/** Starts routing the relay's made-up host to the Worker; stop() puts `fetch` back. */
export async function startWorkerRelay(): Promise<RelayUnderTest> {
  const original = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.host === RELAY_HOST) return exports.default.fetch(input, init);
    return original(input, init);
  };
  return {
    url: (roomId) => `ws://${RELAY_HOST}/r/${roomId}`,
    origin: RELAY_ORIGIN,
    stop: async () => {
      globalThis.fetch = original;
    },
  };
}
