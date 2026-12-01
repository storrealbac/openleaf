import type { App, CompilerPort } from '@core/application';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAssetsBaseUrl, parseRelayUrls } from '../app/config';
import { browserChecks, relayCheck, runChecks, type Check } from '../app/features/selftest/checks';

const RELEASE = { insecureAllowed: false };

async function rowOf(check: Check) {
  const rows = await runChecks([check], () => {});
  return rows[0];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the self-test page’s relay row', () => {
  it('is "not configured" when the build has no relay, and makes no round trip', async () => {
    const roundTrip = vi.fn(() => Promise.resolve(1));
    const check = relayCheck(parseRelayUrls('', RELEASE), roundTrip);
    expect(await rowOf(check)).toMatchObject({ id: 'relay', status: 'notConfigured' });
    expect(roundTrip).not.toHaveBeenCalled();
  });

  it('round-trips through every configured relay', async () => {
    const roundTrip = vi.fn(() => Promise.resolve(12));
    const check = relayCheck(parseRelayUrls('wss://openleaf-relay.seba.zip,wss://relay.home.example.test', RELEASE), roundTrip);
    expect(await rowOf(check)).toMatchObject({ status: 'pass', details: 'wss://openleaf-relay.seba.zip: 12 ms; wss://relay.home.example.test: 12 ms' });
    expect(roundTrip.mock.calls.map((c: unknown[]) => c[0])).toEqual(['wss://openleaf-relay.seba.zip', 'wss://relay.home.example.test']);
  });

  it('fails with the ConfigError for an invalid list, and contacts no relay, not even its valid entries', async () => {
    const roundTrip = vi.fn(() => Promise.resolve(1));
    const check = relayCheck(parseRelayUrls('wss://openleaf-relay.seba.zip,wss://relay.home.example.test/relay', RELEASE), roundTrip);
    const row = await rowOf(check);
    expect(row).toMatchObject({ id: 'relay', status: 'fail' });
    expect(row?.details).toMatch(/^ConfigError: VITE_RELAY_URLS entry 2 "wss:\/\/relay.home.example.test\/relay"/);
    expect(roundTrip).not.toHaveBeenCalled();
  });
});

describe('the self-test page’s TeX files row', () => {
  it('fails with the ConfigError when the address is not configured, and fetches nothing', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('fetched')));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('location', { href: 'https://openleaf.seba.zip/selftest' });
    const checks = browserChecks({
      app: {} as App,
      compiler: {} as CompilerPort,
      assetsBaseUrl: parseAssetsBaseUrl(undefined),
      config: { relays: { kind: 'absent' }, google: { clientId: false, apiKey: false, appId: false } },
    });
    const packageServer = checks.find((c) => c.id === 'packageServer');
    if (!packageServer) throw new Error('no packageServer check');
    const row = await rowOf(packageServer);
    expect(row).toMatchObject({ status: 'fail' });
    expect(row?.details).toMatch(/^ConfigError: VITE_ASSETS_BASE_URL/);
    expect(fetch).not.toHaveBeenCalled();
  });
});
