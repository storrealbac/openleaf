import { describe, expect, it } from 'vitest';
import { DEFAULT_HEARTBEAT_MS, DEFAULT_PORT } from '../src/relay.ts';
import { RelayEnvError, parseRelayEnv } from '../src/env.ts';

const SITE = 'https://openleaf.seba.zip';

function errorOf(env: Record<string, string | undefined>): RelayEnvError {
  try {
    parseRelayEnv(env);
  } catch (error) {
    if (error instanceof RelayEnvError) return error;
    throw error;
  }
  throw new Error(`no error for ${JSON.stringify(env)}`);
}

/** A valid set to which each row adds its one wrong value. */
const ok = { ALLOWED_ORIGINS: SITE };

describe('parseRelayEnv', () => {
  it('gives the documented defaults for the optional variables that are not set', () => {
    expect(parseRelayEnv({ ALLOWED_ORIGINS: SITE })).toEqual({
      port: DEFAULT_PORT,
      host: '0.0.0.0',
      allowedOrigins: [SITE],
      heartbeatMs: DEFAULT_HEARTBEAT_MS,
    });
    expect(DEFAULT_PORT).toBe(8788);
    expect(DEFAULT_HEARTBEAT_MS).toBe(30_000);
  });

  it('reads the configurations in use today as before', () => {
    // tests/e2e/relays.ts
    expect(parseRelayEnv({ PORT: '8789', HOST: '127.0.0.1', ALLOWED_ORIGINS: 'http://127.0.0.1:5300', HEARTBEAT_MS: '5000' })).toEqual({
      port: 8789,
      host: '127.0.0.1',
      allowedOrigins: ['http://127.0.0.1:5300'],
      heartbeatMs: 5000,
    });
    // infra/selfhost/Dockerfile and compose.yaml
    expect(parseRelayEnv({ PORT: '8788', HOST: '0.0.0.0', ALLOWED_ORIGINS: SITE, TRUST_PROXY_HEADER: 'cf-connecting-ip' })).toEqual({
      port: 8788,
      host: '0.0.0.0',
      allowedOrigins: [SITE],
      trustProxyHeader: 'cf-connecting-ip',
      heartbeatMs: 30_000,
    });
    // The development origins, spaces around entries, and "*".
    expect(parseRelayEnv({ ALLOWED_ORIGINS: ' http://localhost:5200 , http://localhost:5201,http://localhost:5203' }).allowedOrigins).toEqual([
      'http://localhost:5200',
      'http://localhost:5201',
      'http://localhost:5203',
    ]);
    expect(parseRelayEnv({ ALLOWED_ORIGINS: '*' }).allowedOrigins).toEqual(['*']);
    expect(parseRelayEnv({ ALLOWED_ORIGINS: SITE, TRUST_PROXY_HEADER: 'X-Forwarded-For' }).trustProxyHeader).toBe('X-Forwarded-For');
    expect(parseRelayEnv({ ALLOWED_ORIGINS: SITE, PORT: '1', HEARTBEAT_MS: '1000' })).toMatchObject({ port: 1, heartbeatMs: 1000 });
    expect(parseRelayEnv({ ALLOWED_ORIGINS: SITE, PORT: '65535' }).port).toBe(65535);
  });

  it.each([
    // ALLOWED_ORIGINS is required: no origin list is supplied in its place.
    ['ALLOWED_ORIGINS', {}, /ALLOWED_ORIGINS is not set/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: '' }, /ALLOWED_ORIGINS is empty/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: ' , ' }, /ALLOWED_ORIGINS entry 1 is blank/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: `${SITE},` }, /ALLOWED_ORIGINS entry 2 is blank/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: `${SITE},,http://localhost:5200` }, /ALLOWED_ORIGINS entry 2 is blank/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: `${SITE}/` }, /ALLOWED_ORIGINS entry 1 "https:\/\/openleaf.seba.zip\/" is not a bare origin/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: `${SITE}/app` }, /ALLOWED_ORIGINS entry 1 .* is not a bare origin/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: 'HTTPS://OPENLEAF.SEBA.ZIP' }, /ALLOWED_ORIGINS entry 1 .* is not a bare origin/],
    ['ALLOWED_ORIGINS', { ALLOWED_ORIGINS: 'openleaf.seba.zip' }, /ALLOWED_ORIGINS entry 1 .* is not a bare origin/],
    ['PORT', { ...ok, PORT: 'abc' }, /PORT must be a whole number from 1 to 65535, got "abc"/],
    ['PORT', { ...ok, PORT: '0' }, /PORT must be/],
    ['PORT', { ...ok, PORT: '80.5' }, /PORT must be/],
    ['PORT', { ...ok, PORT: '70000' }, /PORT must be/],
    ['PORT', { ...ok, PORT: '-1' }, /PORT must be/],
    ['PORT', { ...ok, PORT: '' }, /PORT is empty/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: 'abc' }, /HEARTBEAT_MS must be a whole number of milliseconds from 1000 to 2147483647, got "abc"/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: '30s' }, /HEARTBEAT_MS must be/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: '0' }, /HEARTBEAT_MS must be/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: '999' }, /HEARTBEAT_MS must be/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: '1500.5' }, /HEARTBEAT_MS must be/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: '2147483648' }, /HEARTBEAT_MS must be/],
    ['HEARTBEAT_MS', { ...ok, HEARTBEAT_MS: '' }, /HEARTBEAT_MS is empty/],
    ['HOST', { ...ok, HOST: '' }, /HOST is empty/],
    ['TRUST_PROXY_HEADER', { ...ok, TRUST_PROXY_HEADER: '' }, /TRUST_PROXY_HEADER is empty/],
    ['TRUST_PROXY_HEADER', { ...ok, TRUST_PROXY_HEADER: 'x forwarded for' }, /TRUST_PROXY_HEADER must be a header name/],
    ['TRUST_PROXY_HEADER', { ...ok, TRUST_PROXY_HEADER: 'x-forwarded-for:' }, /TRUST_PROXY_HEADER must be a header name/],
  ] as const)('refuses %s in %j', (variable, env, message) => {
    const error = errorOf(env);
    expect(error.name).toBe('RelayEnvError');
    expect(error.variable).toBe(variable);
    expect(error.message).toMatch(message);
  });
});
