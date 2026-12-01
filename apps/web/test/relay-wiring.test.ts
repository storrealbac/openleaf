import type { SocketLike } from '@lib/transport-relay';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigError, parseRelayUrls, parseTestRelays, readConfig } from '../app/config';
import { collabServices, pageRelays } from '../app/composition/collab';
import { compilerFor, remotePorts } from '../app/composition/production';

/** Every socket the page constructs, by URL. Nothing is ever opened. */
const constructed: string[] = [];

class RecordingSocket implements SocketLike {
  binaryType: BinaryType = 'blob';
  readonly readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(url: string) {
    constructed.push(url);
  }
  send(): void {}
  close(): void {}
}

const ROOM = 'A'.repeat(22);
const handlers = { onFrame() {}, onStatus() {} };
const GOOGLE = { PROD: true, VITE_GOOGLE_CLIENT_ID: 'client.apps.googleusercontent.com', VITE_ASSETS_BASE_URL: 'https://openleaf-tex.seba.zip/v/' };

/** The page's ports for this build environment and these end-to-end globals; joins one room and leaves it. */
function joinWith(env: Record<string, unknown>, hooks: Parameters<typeof remotePorts>[1] = null) {
  const ports = remotePorts(readConfig(env), hooks, { webSocket: RecordingSocket });
  ports.transport.join(ROOM, handlers).leave();
  return { ports, collab: collabServices(ports.enabled, ports.transport) };
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  constructed.length = 0;
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
  vi.unstubAllGlobals();
});

describe('the relays a production page connects to', () => {
  it('one socket to the configured relay, at <relay>/r/<room>', () => {
    const { ports, collab } = joinWith({ ...GOOGLE, VITE_RELAY_URLS: 'wss://openleaf-relay.seba.zip' });
    expect(constructed).toEqual([`wss://openleaf-relay.seba.zip/r/${ROOM}`]);
    expect(ports.transport.relayCount).toBe(1);
    expect(collab?.relayCount).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it('one more socket per extra relay', () => {
    joinWith({ ...GOOGLE, VITE_RELAY_URLS: 'wss://openleaf-relay.seba.zip,wss://relay.home.example.test/' });
    expect(constructed).toEqual([`wss://openleaf-relay.seba.zip/r/${ROOM}`, `wss://relay.home.example.test/r/${ROOM}`]);
  });

  it('none when the relays are not configured, and no Share control', () => {
    const { ports, collab } = joinWith({ ...GOOGLE, VITE_RELAY_URLS: '' });
    expect(constructed).toEqual([]);
    expect(ports.transport.relayCount).toBe(0);
    expect(collab).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('none at all for an invalid list, not even to its valid entries; the ConfigError is written once', () => {
    const { ports, collab } = joinWith({ ...GOOGLE, VITE_RELAY_URLS: 'wss://openleaf-relay.seba.zip,https://relay.home.example.test' });
    expect(constructed).toEqual([]);
    expect(ports.transport.relayCount).toBe(0);
    expect(collab).toBeNull();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]?.[0]).toBeInstanceOf(ConfigError);
    expect(errors.mock.calls[0]?.[0]).toMatchObject({ variable: 'VITE_RELAY_URLS', index: 2, reason: 'scheme' });
  });

  it('none in a production build for a ws:// relay', () => {
    const { ports } = joinWith({ ...GOOGLE, VITE_RELAY_URLS: 'ws://relay.example.test' });
    expect(constructed).toEqual([]);
    expect(ports.transport.relayCount).toBe(0);
  });

  it('none without a Google client id (collaboration needs Drive), as documented', () => {
    const { ports } = joinWith({ PROD: true, VITE_RELAY_URLS: 'wss://openleaf-relay.seba.zip' });
    expect(constructed).toEqual([]);
    expect(ports.enabled).toBe(false);
  });
});

describe('the page’s engine without a TeX files address', () => {
  it('is never pointed at the page’s own origin: warming up and compiling reject with the ConfigError, written once', async () => {
    const compiler = compilerFor(readConfig({ PROD: true }).assetsBaseUrl);
    await expect(compiler.warmUp()).rejects.toMatchObject({ name: 'ConfigError', variable: 'VITE_ASSETS_BASE_URL', reason: 'unset' });
    await expect(compiler.run({ tool: 'pdflatex', mainFile: 'main.tex', files: new Map() })).rejects.toBeInstanceOf(ConfigError);
    expect(errors).toHaveBeenCalledTimes(1);
  });
});

describe('the relays an end-to-end page connects to', () => {
  const HOOKS_BUILD = { PROD: true, VITE_E2E_HOOKS: '1', VITE_RELAY_URLS: 'wss://openleaf-relay.seba.zip', VITE_ASSETS_BASE_URL: 'http://localhost:5190/' };
  const SIMULATOR = 'http://127.0.0.1:5206';

  beforeEach(() => {
    vi.stubGlobal('window', {});
  });

  it('the loopback relays the page named, one socket each', () => {
    joinWith(HOOKS_BUILD, { driveSimulator: SIMULATOR, collabRelays: ['ws://127.0.0.1:8788', 'ws://127.0.0.1:8789'] });
    expect(constructed).toEqual([`ws://127.0.0.1:8788/r/${ROOM}`, `ws://127.0.0.1:8789/r/${ROOM}`]);
  });

  it('never the build’s relays when the page named none', () => {
    const { ports } = joinWith(HOOKS_BUILD, { driveSimulator: SIMULATOR });
    expect(constructed).toEqual([]);
    expect(ports.transport.relayCount).toBe(0);
  });

  it('none when one of the page’s relays is not on this machine; the ConfigError is written', () => {
    const { ports } = joinWith(HOOKS_BUILD, { driveSimulator: SIMULATOR, collabRelays: ['ws://127.0.0.1:8788', 'wss://openleaf-relay.seba.zip'] });
    expect(constructed).toEqual([]);
    expect(ports.transport.relayCount).toBe(0);
    expect(errors.mock.calls[0]?.[0]).toMatchObject({ name: 'ConfigError', variable: '__collabRelays', index: 2 });
  });

  it('no Drive and no relay when the simulator address is not on this machine, even with a client id', () => {
    const { ports } = joinWith({ ...HOOKS_BUILD, VITE_GOOGLE_CLIENT_ID: 'client.apps.googleusercontent.com' }, { driveSimulator: 'https://drive.example.test', collabRelays: ['ws://127.0.0.1:8788'] });
    expect(constructed).toEqual([]);
    expect(ports.enabled).toBe(false);
    expect(errors.mock.calls[0]?.[0]).toMatchObject({ name: 'ConfigError', variable: '__driveSimulator' });
  });

  it('no Drive and no relay when the account the page asked for is not a test account', () => {
    const { ports } = joinWith(HOOKS_BUILD, { driveSimulator: SIMULATOR, driveAccount: { email: 'ada@gmail.com', name: 'Ada', tokenPrefix: 'ada-token-' }, collabRelays: ['ws://127.0.0.1:8788'] });
    expect(constructed).toEqual([]);
    expect(ports.enabled).toBe(false);
    expect(errors.mock.calls[0]?.[0]).toMatchObject({ name: 'ConfigError', variable: '__driveAccount' });
  });
});

describe('the relays of an end-to-end page (window.__collabRelays)', () => {
  const build = parseRelayUrls('wss://openleaf-relay.seba.zip', { insecureAllowed: false });

  it('are absent when the page names none, and never the build’s list', () => {
    expect(pageRelays({ simulator: true, collabRelays: undefined, build })).toEqual({ kind: 'absent' });
    expect(pageRelays({ simulator: true, collabRelays: [], build })).toEqual({ kind: 'absent' });
  });

  it('are the page’s loopback relays, as given', () => {
    expect(pageRelays({ simulator: true, collabRelays: ['ws://127.0.0.1:8788', 'ws://127.0.0.1:8789'], build })).toEqual({
      kind: 'relays',
      urls: ['ws://127.0.0.1:8788', 'ws://127.0.0.1:8789'],
    });
  });

  it('are a ConfigError for one entry that is not a loopback ws:// address, or a value that is not a list', () => {
    expect(pageRelays({ simulator: true, collabRelays: ['ws://127.0.0.1:8788', 'wss://openleaf-relay.seba.zip'], build })).toMatchObject({
      name: 'ConfigError',
      variable: '__collabRelays',
      reason: 'not-loopback',
      index: 2,
      entry: 'wss://openleaf-relay.seba.zip',
    });
    expect(parseTestRelays('ws://127.0.0.1:8788')).toMatchObject({ variable: '__collabRelays', reason: 'not-a-list' });
    expect(parseTestRelays(['ws://127.0.0.1:8788', 'ws://127.0.0.1:8788'])).toMatchObject({ variable: '__collabRelays', reason: 'duplicate', index: 2 });
  });

  it('are the build’s outside the simulator', () => {
    expect(pageRelays({ simulator: false, collabRelays: ['ws://127.0.0.1:8788'], build })).toBe(build);
  });
});
