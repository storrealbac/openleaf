/*
 * The web app's build configuration, read once. This is the only module of apps/web/app that
 * reads import.meta.env; everything else takes its values from BUILD_CONFIG, through the
 * compositions' options.
 *
 * Each value has one source and no stand-in destination. A missing value that has no documented
 * meaning, or a value that does not parse, is a ConfigError, kept as a value: nothing throws while
 * a module loads, and the composition that would have used it turns that service off and writes
 * the error once with console.error. A build (`vite build`) refuses the same errors before it
 * writes anything (the plugin in vite.config.ts calls buildConfigErrors).
 *
 * The parsers are pure functions of plain values, so the Node tests, vite.config.ts and the release
 * scripts (infra/release/*.mjs, Node strips the types) call the same code. This module imports
 * nothing, so the prerendered public pages may import it: keep it small.
 *
 * Errors name the variable and the reason. They may print a relay address, a test hook's value or
 * the repository address; they never print a Google value.
 */

export type ConfigReason =
  | 'unset'
  | 'empty'
  | 'not-a-url'
  | 'scheme'
  | 'insecure'
  | 'path'
  | 'query-or-fragment'
  | 'credentials'
  | 'duplicate'
  | 'blank'
  | 'not-loopback'
  | 'not-a-list'
  | 'not-a-test-account';

/** A configuration value that is missing or does not parse. `index` (from 1) and `entry` say which entry of a list. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly variable: string;
  readonly reason: ConfigReason;
  readonly index: number | undefined;
  readonly entry: string | undefined;

  constructor(variable: string, reason: ConfigReason, detail: string, list?: { index: number; entry: string }) {
    super(list ? `${variable} entry ${list.index} "${list.entry}" ${detail}` : `${variable} ${detail}`);
    this.variable = variable;
    this.reason = reason;
    this.index = list?.index;
    this.entry = list?.entry;
  }
}

const reported = new WeakSet<ConfigError>();

/** Writes a configuration error to the console, once per error. */
export function reportConfigError(error: ConfigError): void {
  if (reported.has(error)) return;
  reported.add(error);
  console.error(error);
}

// ---------------------------------------------------------------------------------------------
// Relays (VITE_RELAY_URLS, and window.__collabRelays in an end-to-end run)

/** No relay on purpose (unset or empty): no collaboration, no socket. */
export interface NoRelays {
  kind: 'absent';
}
export interface RelayList {
  kind: 'relays';
  /** Base URLs as given, without trailing slashes. The room is at `<url>/r/<roomId>`. */
  urls: readonly string[];
}
export type RelaySetting = NoRelays | RelayList | ConfigError;

const ABSENT: NoRelays = { kind: 'absent' };
const RELAYS = 'VITE_RELAY_URLS';

/**
 * The relays of a comma-separated list. Unset, empty or blank: absent. Otherwise every entry must
 * be a wss:// origin (ws:// too when `insecureAllowed`: a development or test build), with no path,
 * query, fragment or user name, listed once. The first entry that is not is the ConfigError.
 */
export function parseRelayUrls(value: unknown, { insecureAllowed }: { insecureAllowed: boolean }): RelaySetting {
  if (value === undefined) return ABSENT;
  if (typeof value !== 'string') return new ConfigError(RELAYS, 'not-a-list', 'is not a comma-separated list of addresses');
  if (value.trim() === '') return ABSENT;
  const urls: string[] = [];
  const seen: string[] = [];
  const parts = value.split(',');
  for (const [i, part] of parts.entries()) {
    const entry = part.trim();
    const fail = (reason: ConfigReason, detail: string) => new ConfigError(RELAYS, reason, detail, { index: i + 1, entry });
    if (entry === '') return fail('blank', 'is blank (two commas in a row, or a comma at the end)');
    const raw = entry.replace(/\/+$/, '');
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail('not-a-url', 'is not an address; write it as wss://relay.example.com');
    }
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return fail('scheme', 'is not a wss:// address');
    if (!raw.toLowerCase().startsWith(`${url.protocol}//`)) return fail('not-a-url', 'is not an address; write it as wss://relay.example.com');
    if (url.username !== '' || url.password !== '' || raw.includes('@')) return fail('credentials', 'has a user name or password');
    if (url.search !== '' || url.hash !== '' || /[?#]/.test(raw)) return fail('query-or-fragment', 'has a query or a fragment');
    if (url.pathname !== '/' || raw.slice(url.protocol.length + 2).includes('/')) return fail('path', 'has a path: give the relay’s origin only, the app adds /r/<room>');
    if (url.protocol === 'ws:' && !insecureAllowed) return fail('insecure', 'is not encrypted: a production build takes wss:// only');
    if (seen.includes(url.href)) return fail('duplicate', 'is listed twice');
    seen.push(url.href);
    urls.push(raw);
  }
  return { kind: 'relays', urls };
}

const LOOPBACK_RELAY = /^ws:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;

/**
 * The relays an end-to-end page named in `window.__collabRelays`: undefined or an empty list is
 * absent, every entry must be a loopback ws:// address with a port, listed once.
 */
export function parseTestRelays(value: unknown): RelaySetting {
  const variable = '__collabRelays';
  if (value === undefined) return ABSENT;
  if (!Array.isArray(value)) return new ConfigError(variable, 'not-a-list', 'is not a list of addresses');
  if (value.length === 0) return ABSENT;
  const urls: string[] = [];
  for (const [i, entry] of (value as unknown[]).entries()) {
    const list = { index: i + 1, entry: typeof entry === 'string' ? entry : String(entry) };
    if (typeof entry !== 'string' || !LOOPBACK_RELAY.test(entry)) return new ConfigError(variable, 'not-loopback', 'is not a relay on this machine (localhost, 127.0.0.1 or [::1], with a port)', list);
    if (urls.includes(entry)) return new ConfigError(variable, 'duplicate', 'is listed twice', list);
    urls.push(entry);
  }
  return { kind: 'relays', urls };
}

// ---------------------------------------------------------------------------------------------
// Other addresses

const ASSETS = 'VITE_ASSETS_BASE_URL';

/**
 * Where manifest.json and the TeX Live tree are served, as given. There is no default in the
 * code: the development server gets one from apps/web/.env.development, and a build must be told.
 */
export function parseAssetsBaseUrl(value: unknown): string | ConfigError {
  const what = 'Give the http(s) address of the folder that holds the TeX files’ manifest.json (apps/web/README.md)';
  if (value === undefined) return new ConfigError(ASSETS, 'unset', `is not set. ${what}.`);
  if (typeof value !== 'string' || value.trim() === '') return new ConfigError(ASSETS, 'empty', `is empty. ${what}.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return new ConfigError(ASSETS, 'not-a-url', `is not an absolute address. ${what}.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return new ConfigError(ASSETS, 'scheme', `is not an http(s) address. ${what}.`);
  return value;
}

const SOURCE = 'VITE_SOURCE_REPOSITORY_URL';

/** The owner's repository, linked when the build names no other (decision of 2026-11-30). infra/release/checks.mjs imports it. */
export const DEFAULT_SOURCE_REPOSITORY_URL = 'https://github.com/storrealbac/openleaf';

/**
 * The source repository the Licenses page and the footer link (the AGPL's offer of source). Unset:
 * the owner's repository. Empty: null, the page says the source will be linked there. Otherwise an
 * https address without a user name, returned without its trailing slash.
 */
export function parseSourceRepositoryUrl(value: unknown): string | null | ConfigError {
  const raw = value === undefined ? DEFAULT_SOURCE_REPOSITORY_URL : value;
  if (typeof raw !== 'string') return new ConfigError(SOURCE, 'not-a-url', 'is not an address');
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const fail = (reason: ConfigReason, detail: string) =>
    new ConfigError(SOURCE, reason, `"${trimmed}" ${detail}; leave it unset for ${DEFAULT_SOURCE_REPOSITORY_URL}, or empty for no link`);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return fail('not-a-url', 'is not an address');
  }
  if (url.protocol !== 'https:') return fail('scheme', 'is not an https:// address');
  if (url.username !== '' || url.password !== '') return fail('credentials', 'has a user name or password');
  return url.href.replace(/\/$/, '');
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

// ---------------------------------------------------------------------------------------------
// The whole configuration

export interface BuildConfig {
  /** A production build (`vite build`), where ws:// relays are refused unless the test hooks are on. */
  production: boolean;
  /** VITE_E2E_HOOKS=1: the end-to-end switches (Drive and Zotero simulators, test relays) are on. */
  e2eHooks: boolean;
  relays: RelaySetting;
  assetsBaseUrl: string | ConfigError;
  /** Google values: null when unset or blank. Never printed. */
  googleClientId: string | null;
  googleApiKey: string | null;
  googleAppId: string | null;
  sourceRepositoryUrl: string | null | ConfigError;
  /** The app's own base path, where the templates gallery is served. */
  baseUrl: string;
}

/** The configuration of a build environment (import.meta.env, or Vite's resolved env in vite.config.ts). */
export function readConfig(env: Readonly<Record<string, unknown>>): BuildConfig {
  const production = env['PROD'] === true;
  const e2eHooks = env['VITE_E2E_HOOKS'] === '1';
  return {
    production,
    e2eHooks,
    relays: parseRelayUrls(env['VITE_RELAY_URLS'], { insecureAllowed: !production || e2eHooks }),
    assetsBaseUrl: parseAssetsBaseUrl(env['VITE_ASSETS_BASE_URL']),
    googleClientId: nonEmpty(env['VITE_GOOGLE_CLIENT_ID']),
    googleApiKey: nonEmpty(env['VITE_GOOGLE_API_KEY']),
    googleAppId: nonEmpty(env['VITE_GOOGLE_APP_ID']),
    sourceRepositoryUrl: parseSourceRepositoryUrl(env['VITE_SOURCE_REPOSITORY_URL']),
    // Vite always sets BASE_URL; '/' is Vite's own default base, for a caller without Vite.
    baseUrl: typeof env['BASE_URL'] === 'string' ? env['BASE_URL'] : '/',
  };
}

/**
 * What stops `vite build` or the development server before anything is written or served. A
 * build must be given VITE_RELAY_URLS (empty: a build without collaboration, on purpose) and
 * VITE_ASSETS_BASE_URL. The development server accepts them unset: the app then has no
 * collaboration, and its first compile reports the missing TeX files' address.
 */
export function buildConfigErrors(env: Readonly<Record<string, unknown>>, command: 'build' | 'serve'): ConfigError[] {
  const config = readConfig(env);
  const errors = [config.relays, config.assetsBaseUrl, config.sourceRepositoryUrl].filter((v): v is ConfigError => v instanceof ConfigError);
  if (command === 'serve') return errors.filter((e) => e.reason !== 'unset');
  if (env[RELAYS] === undefined) {
    errors.unshift(new ConfigError(RELAYS, 'unset', 'is not set. Give the relays’ wss:// addresses, comma separated, or an empty value to build without collaboration.'));
  }
  return errors;
}

/**
 * import.meta.env, key by key: Vite writes each value in at build time, so no other variable of
 * the environment reaches the bundle. Node (the release scripts and vite.config.ts load this module)
 * has no import.meta.env, and reading a key of undefined throws there: that is the one case caught.
 */
function viteEnv(): Record<string, unknown> {
  try {
    return {
      PROD: import.meta.env.PROD,
      BASE_URL: import.meta.env.BASE_URL,
      VITE_E2E_HOOKS: import.meta.env['VITE_E2E_HOOKS'],
      VITE_RELAY_URLS: import.meta.env['VITE_RELAY_URLS'],
      VITE_ASSETS_BASE_URL: import.meta.env['VITE_ASSETS_BASE_URL'],
      VITE_GOOGLE_CLIENT_ID: import.meta.env['VITE_GOOGLE_CLIENT_ID'],
      VITE_GOOGLE_API_KEY: import.meta.env['VITE_GOOGLE_API_KEY'],
      VITE_GOOGLE_APP_ID: import.meta.env['VITE_GOOGLE_APP_ID'],
      VITE_SOURCE_REPOSITORY_URL: import.meta.env['VITE_SOURCE_REPOSITORY_URL'],
    };
  } catch {
    return {};
  }
}

/** This build's configuration. */
export const BUILD_CONFIG: BuildConfig = readConfig(viteEnv());
