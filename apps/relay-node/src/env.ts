// The Node relay's settings, read once from the environment by main.ts. A setting that is
// missing or wrong stops the relay before it listens, with a RelayEnvError that names the
// variable: no other value is put in its place, because a relay that starts with the wrong
// origins or port looks healthy and refuses the real site where nobody can read why.
import { DEFAULT_HEARTBEAT_MS, DEFAULT_PORT, type RelayOptions } from './relay.ts';

export const DEFAULT_HOST = '0.0.0.0';
/** A shorter interval drops sockets that are only slow to answer a ping. */
export const MIN_HEARTBEAT_MS = 1_000;
/** Node runs a longer setInterval delay as 1 ms (TimeoutOverflowWarning), which would drop every socket. */
export const MAX_HEARTBEAT_MS = 2_147_483_647;

export type RelayVariable = 'PORT' | 'HOST' | 'ALLOWED_ORIGINS' | 'TRUST_PROXY_HEADER' | 'HEARTBEAT_MS';

export class RelayEnvError extends Error {
  override readonly name = 'RelayEnvError';
  // A plain field, not a constructor parameter property: Node runs this file by stripping
  // types, and it refuses parameter properties.
  readonly variable: RelayVariable;
  constructor(variable: RelayVariable, message: string) {
    super(message);
    this.variable = variable;
  }
}

export interface RelayEnv extends RelayOptions {
  port: number;
  host: string;
  heartbeatMs: number;
}

/** A header name as HTTP defines it (a token): letters, digits and !#$%&'*+-.^_`|~. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * The value of an optional variable, or undefined when it is not set. Set but empty is an
 * error: nothing that starts the relay passes an empty value to mean "not set" (compose
 * passes only ALLOWED_ORIGINS, required, and TRUST_PROXY_HEADER, which it never leaves empty).
 */
function optional(env: Readonly<Record<string, string | undefined>>, variable: RelayVariable): string | undefined {
  const value = env[variable];
  if (value === undefined) return undefined;
  if (value.trim() === '') throw new RelayEnvError(variable, `${variable} is empty; leave it unset for the default or give a value`);
  return value;
}

function wholeNumber(raw: string, variable: RelayVariable, min: number, max: number, rule: string): number {
  const value = /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RelayEnvError(variable, `${variable} must be ${rule}, got "${raw}"`);
  }
  return value;
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function origins(raw: string | undefined): string[] {
  if (raw === undefined) {
    throw new RelayEnvError('ALLOWED_ORIGINS', 'ALLOWED_ORIGINS is not set; give the site origin, for example https://openleaf.seba.zip');
  }
  if (raw === '') throw new RelayEnvError('ALLOWED_ORIGINS', 'ALLOWED_ORIGINS is empty; give the site origin, for example https://openleaf.seba.zip');
  return raw.split(',').map((entry, index) => {
    const origin = entry.trim();
    const n = index + 1;
    if (origin === '') throw new RelayEnvError('ALLOWED_ORIGINS', `ALLOWED_ORIGINS entry ${n} is blank`);
    if (origin === '*') return origin;
    // The browser's Origin header is compared as is, so a trailing slash, a path or capitals would refuse the site.
    if (originOf(origin) !== origin) {
      throw new RelayEnvError(
        'ALLOWED_ORIGINS',
        `ALLOWED_ORIGINS entry ${n} "${origin}" is not a bare origin (scheme://host[:port], lower case, no path or trailing slash) or "*"`,
      );
    }
    return origin;
  });
}

/** The relay's options from the environment, or a RelayEnvError naming the first wrong variable. */
export function parseRelayEnv(env: Readonly<Record<string, string | undefined>>): RelayEnv {
  const allowedOrigins = origins(env['ALLOWED_ORIGINS']);
  const rawPort = optional(env, 'PORT');
  const port = rawPort === undefined ? DEFAULT_PORT : wholeNumber(rawPort, 'PORT', 1, 65_535, 'a whole number from 1 to 65535');
  const host = optional(env, 'HOST') ?? DEFAULT_HOST;
  const rawHeartbeat = optional(env, 'HEARTBEAT_MS');
  const heartbeatMs =
    rawHeartbeat === undefined
      ? DEFAULT_HEARTBEAT_MS
      : wholeNumber(rawHeartbeat, 'HEARTBEAT_MS', MIN_HEARTBEAT_MS, MAX_HEARTBEAT_MS, `a whole number of milliseconds from ${MIN_HEARTBEAT_MS} to ${MAX_HEARTBEAT_MS}`);
  const trustProxyHeader = optional(env, 'TRUST_PROXY_HEADER');
  if (trustProxyHeader !== undefined && !HEADER_NAME.test(trustProxyHeader)) {
    throw new RelayEnvError('TRUST_PROXY_HEADER', `TRUST_PROXY_HEADER must be a header name such as cf-connecting-ip or x-forwarded-for, got "${trustProxyHeader}"`);
  }
  return { port, host, allowedOrigins, ...(trustProxyHeader === undefined ? {} : { trustProxyHeader }), heartbeatMs };
}
