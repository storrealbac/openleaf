import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  DEFAULT_SOURCE_REPOSITORY_URL,
  buildConfigErrors,
  parseAssetsBaseUrl,
  parseRelayUrls,
  parseSourceRepositoryUrl,
  readConfig,
} from '../app/config';

const RELEASE = { insecureAllowed: false };
const DEVELOPMENT = { insecureAllowed: true };

function relayError(value: string, options = RELEASE): ConfigError {
  const result = parseRelayUrls(value, options);
  if (!(result instanceof ConfigError)) throw new Error(`expected a ConfigError for ${value}, got ${JSON.stringify(result)}`);
  return result;
}

describe('VITE_RELAY_URLS', () => {
  it('is absent when unset, empty or blank', () => {
    expect(parseRelayUrls(undefined, RELEASE)).toEqual({ kind: 'absent' });
    expect(parseRelayUrls('', RELEASE)).toEqual({ kind: 'absent' });
    expect(parseRelayUrls('  ', RELEASE)).toEqual({ kind: 'absent' });
  });

  it('gives the same strings as before for the configurations in use', () => {
    expect(parseRelayUrls('wss://openleaf-relay.seba.zip', RELEASE)).toEqual({ kind: 'relays', urls: ['wss://openleaf-relay.seba.zip'] });
    expect(parseRelayUrls('wss://openleaf-relay.seba.zip,wss://relay.home.example.test', RELEASE)).toEqual({
      kind: 'relays',
      urls: ['wss://openleaf-relay.seba.zip', 'wss://relay.home.example.test'],
    });
    expect(parseRelayUrls(' wss://a.example.test , wss://b.example.test:8443 ', RELEASE)).toEqual({ kind: 'relays', urls: ['wss://a.example.test', 'wss://b.example.test:8443'] });
  });

  it('accepts a trailing slash and removes it', () => {
    expect(parseRelayUrls('wss://openleaf-relay.seba.zip/', RELEASE)).toEqual({ kind: 'relays', urls: ['wss://openleaf-relay.seba.zip'] });
  });

  it('accepts ws:// only in a development or test build', () => {
    expect(parseRelayUrls('ws://127.0.0.1:8788', DEVELOPMENT)).toEqual({ kind: 'relays', urls: ['ws://127.0.0.1:8788'] });
    expect(relayError('ws://127.0.0.1:8788')).toMatchObject({ variable: 'VITE_RELAY_URLS', reason: 'insecure', index: 1, entry: 'ws://127.0.0.1:8788' });
  });

  const invalid: [string, string, number, string][] = [
    ['openleaf-relay.seba.zip', 'not-a-url', 1, 'openleaf-relay.seba.zip'],
    ['wss//openleaf-relay.seba.zip', 'not-a-url', 1, 'wss//openleaf-relay.seba.zip'],
    ['https://openleaf-relay.seba.zip', 'scheme', 1, 'https://openleaf-relay.seba.zip'],
    ['wss://a.example.test,ftp://b.example.test', 'scheme', 2, 'ftp://b.example.test'],
    ['wss://a.example.test/relay', 'path', 1, 'wss://a.example.test/relay'],
    ['wss://a.example.test?x=1', 'query-or-fragment', 1, 'wss://a.example.test?x=1'],
    ['wss://a.example.test#x', 'query-or-fragment', 1, 'wss://a.example.test#x'],
    ['wss://user:pw@a.example.test', 'credentials', 1, 'wss://user:pw@a.example.test'],
    ['wss://a.example.test,wss://a.example.test/', 'duplicate', 2, 'wss://a.example.test/'],
    ['wss://a.example.test,,wss://b.example.test', 'blank', 2, ''],
    ['wss://a.example.test,', 'blank', 2, ''],
  ];
  it.each(invalid)('%j is a ConfigError (%s, entry %i)', (value, reason, index, entry) => {
    const error = relayError(value);
    expect(error).toBeInstanceOf(ConfigError);
    expect(error.name).toBe('ConfigError');
    expect(error).toMatchObject({ variable: 'VITE_RELAY_URLS', reason, index, entry });
    expect(error.message).toContain('VITE_RELAY_URLS');
    expect(error.message).toContain(`entry ${index}`);
  });
});

describe('VITE_ASSETS_BASE_URL', () => {
  it('is the address as given', () => {
    expect(parseAssetsBaseUrl('http://localhost:5190/')).toBe('http://localhost:5190/');
    expect(parseAssetsBaseUrl('https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/')).toBe('https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/');
  });

  it('has no default: unset, empty or not an http(s) address is a ConfigError', () => {
    expect(parseAssetsBaseUrl(undefined)).toMatchObject({ name: 'ConfigError', variable: 'VITE_ASSETS_BASE_URL', reason: 'unset' });
    expect(parseAssetsBaseUrl('')).toMatchObject({ variable: 'VITE_ASSETS_BASE_URL', reason: 'empty' });
    expect(parseAssetsBaseUrl('/')).toMatchObject({ variable: 'VITE_ASSETS_BASE_URL', reason: 'not-a-url' });
    expect(parseAssetsBaseUrl('ftp://tex.example.test/')).toMatchObject({ variable: 'VITE_ASSETS_BASE_URL', reason: 'scheme' });
  });
});

describe('VITE_SOURCE_REPOSITORY_URL', () => {
  it('links the owner’s repository when unset, nothing when empty, and the address without its trailing slash', () => {
    expect(DEFAULT_SOURCE_REPOSITORY_URL).toBe('https://github.com/storrealbac/openleaf');
    expect(parseSourceRepositoryUrl(undefined)).toBe('https://github.com/storrealbac/openleaf');
    expect(parseSourceRepositoryUrl('')).toBeNull();
    expect(parseSourceRepositoryUrl('https://example.org/fork/')).toBe('https://example.org/fork');
  });

  it('is a ConfigError for anything but an https address without a user name', () => {
    expect(parseSourceRepositoryUrl('http://example.org/a')).toMatchObject({ name: 'ConfigError', variable: 'VITE_SOURCE_REPOSITORY_URL', reason: 'scheme' });
    expect(parseSourceRepositoryUrl('github.com/x/y')).toMatchObject({ variable: 'VITE_SOURCE_REPOSITORY_URL', reason: 'not-a-url' });
    expect(parseSourceRepositoryUrl('https://user:pw@example.org/')).toMatchObject({ variable: 'VITE_SOURCE_REPOSITORY_URL', reason: 'credentials' });
  });
});

describe('the Google values', () => {
  it('are read, trimmed, and never printed in an error', () => {
    const config = readConfig({ VITE_GOOGLE_CLIENT_ID: ' id.apps.googleusercontent.com ', VITE_GOOGLE_API_KEY: '', VITE_RELAY_URLS: 'https://x.example.test' });
    expect(config.googleClientId).toBe('id.apps.googleusercontent.com');
    expect(config.googleApiKey).toBeNull();
    expect(config.googleAppId).toBeNull();
    expect(String(config.relays)).not.toContain('googleusercontent');
  });
});

describe('the build check (vite.config.ts)', () => {
  const PRODUCTION = { PROD: true, VITE_ASSETS_BASE_URL: 'https://openleaf-tex.seba.zip/tl2026.1.0-b63c4427d457/', VITE_RELAY_URLS: 'wss://openleaf-relay.seba.zip' };
  // libs/testing/src/layers.ts, TEST_BUILD.
  const SELFTEST = { PROD: true, VITE_E2E_HOOKS: '1', VITE_GOOGLE_CLIENT_ID: '', VITE_GOOGLE_API_KEY: '', VITE_GOOGLE_APP_ID: '', VITE_RELAY_URLS: '', VITE_ASSETS_BASE_URL: 'http://localhost:5190/' };

  it('passes the production and the self-test builds', () => {
    expect(buildConfigErrors(PRODUCTION, 'build')).toEqual([]);
    expect(buildConfigErrors(SELFTEST, 'build')).toEqual([]);
  });

  it('fails a build without VITE_RELAY_URLS or VITE_ASSETS_BASE_URL', () => {
    const { VITE_RELAY_URLS: _r, ...noRelays } = PRODUCTION;
    expect(buildConfigErrors(noRelays, 'build')).toMatchObject([{ name: 'ConfigError', variable: 'VITE_RELAY_URLS', reason: 'unset' }]);
    expect(buildConfigErrors(noRelays, 'build')[0]?.message).toMatch(/empty value/);
    const { VITE_ASSETS_BASE_URL: _a, ...noAssets } = PRODUCTION;
    expect(buildConfigErrors(noAssets, 'build')).toMatchObject([{ variable: 'VITE_ASSETS_BASE_URL', reason: 'unset' }]);
  });

  it('fails a build with an invalid value, and ws:// in a production build without the test hooks', () => {
    expect(buildConfigErrors({ ...PRODUCTION, VITE_RELAY_URLS: 'https://openleaf-relay.seba.zip' }, 'build')).toMatchObject([{ variable: 'VITE_RELAY_URLS', reason: 'scheme' }]);
    expect(buildConfigErrors({ ...PRODUCTION, VITE_RELAY_URLS: 'ws://relay.example.test' }, 'build')).toMatchObject([{ variable: 'VITE_RELAY_URLS', reason: 'insecure' }]);
    expect(buildConfigErrors({ ...SELFTEST, VITE_RELAY_URLS: 'ws://127.0.0.1:8788' }, 'build')).toEqual([]);
    expect(buildConfigErrors({ ...PRODUCTION, VITE_SOURCE_REPOSITORY_URL: 'http://example.org/a' }, 'build')).toMatchObject([{ variable: 'VITE_SOURCE_REPOSITORY_URL' }]);
  });

  it('lets the development server start with nothing set, and stops it for an invalid value', () => {
    expect(buildConfigErrors({ PROD: false }, 'serve')).toEqual([]);
    expect(buildConfigErrors({ PROD: false, VITE_ASSETS_BASE_URL: 'http://localhost:5190/', VITE_RELAY_URLS: 'ws://127.0.0.1:8788' }, 'serve')).toEqual([]);
    expect(buildConfigErrors({ PROD: false, VITE_RELAY_URLS: 'https://x.example.test' }, 'serve')).toMatchObject([{ variable: 'VITE_RELAY_URLS', reason: 'scheme' }]);
  });
});
