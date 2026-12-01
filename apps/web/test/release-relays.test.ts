// The rule of infra/release/deploy.mjs that decides, after the relay Worker is published, whether
// the previous version goes back. The script itself is never run here: it publishes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PublishedRelayError, relayHealth, relayVerdict, type RelayHealth } from '../../../infra/release/relay-health.ts';
import { ConfigError } from '../app/config';

const PRODUCTION = readFileSync(new URL('../../../infra/release/proposed/relay.wrangler.jsonc', import.meta.url), 'utf8');
const OURS = 'wss://openleaf-relay.seba.zip';
const HOME = 'wss://relay.home.example.test';

function health(relayUrls: string, config = PRODUCTION): RelayHealth {
  const result = relayHealth(relayUrls, config);
  if (result instanceof Error) throw result;
  return result;
}

function failure(relayUrls: string | undefined, config = PRODUCTION): Error {
  const result = relayHealth(relayUrls, config);
  if (!(result instanceof Error)) throw new Error(`expected an error, got ${JSON.stringify(result)}`);
  return result;
}

describe('the relays a publication checks', () => {
  it('are the published one, read from the production configuration, and the others', () => {
    expect(health(OURS)).toEqual({ published: ['https://openleaf-relay.seba.zip/health'], others: [] });
    expect(health(`${HOME}:8443 , WSS://OpenLeaf-Relay.Seba.Zip/`)).toEqual({
      published: ['https://openleaf-relay.seba.zip/health'],
      others: ['https://relay.home.example.test:8443/health'],
    });
  });

  it('are refused, by name, when the list names no published relay', () => {
    for (const list of [HOME, `${OURS}:8443`, 'wss://x.openleaf-relay.seba.zip', '', undefined]) {
      const error = failure(list);
      expect(error, String(list)).toBeInstanceOf(PublishedRelayError);
      expect(String(error)).toMatch(/^PublishedRelayError: VITE_RELAY_URLS names no relay this release publishes \(wss:\/\/openleaf-relay\.seba\.zip\)/);
    }
    expect(failure(HOME).message).toContain(HOME);
  });

  it('are refused when the configuration publishes the relay at no custom domain, with no other address in its place', () => {
    for (const config of ['{}', '{ "routes": [] }', '{ "routes": [{ "pattern": "openleaf-relay.seba.zip/*", "zone_name": "seba.zip" }] }']) {
      expect(failure(OURS, config), config).toBeInstanceOf(PublishedRelayError);
      expect(failure(OURS, config).message).toContain('no custom domain');
    }
    expect(failure(OURS, '{ "routes": [').message).toContain('does not parse');
  });

  it('are refused with the app’s own error when the app would refuse the list', () => {
    expect(failure(`${OURS},${OURS}/`)).toBeInstanceOf(ConfigError);
    expect(failure('ws://openleaf-relay.seba.zip')).toMatchObject({ variable: 'VITE_RELAY_URLS', reason: 'insecure' });
  });
});

describe('after the relay is published', () => {
  const both = health(`${OURS},${HOME}`);
  const ours = 'https://openleaf-relay.seba.zip/health';
  const home = 'https://relay.home.example.test/health';

  it('nothing goes back while every relay answers', () => {
    expect(relayVerdict(both, [])).toEqual({ broken: [], warnings: [] });
  });

  it('only a warning follows when another relay does not answer', () => {
    expect(relayVerdict(both, [home])).toEqual({ broken: [], warnings: [home] });
  });

  it('the previous version goes back when the published relay does not answer, whatever the others do', () => {
    expect(relayVerdict(both, [ours])).toEqual({ broken: [ours], warnings: [] });
    expect(relayVerdict(both, [home, ours])).toEqual({ broken: [ours], warnings: [home] });
  });
});
