// Which relay decides whether a publication stays (deploy.mjs). Pure functions of plain values, so
// apps/web/test/release-relays.test.ts tests them without publishing anything.
//
// The site connects to every relay of VITE_RELAY_URLS, but deploy.mjs publishes one of them: the
// Worker of proposed/relay.wrangler.jsonc, at that file's custom domains. Only those addresses say
// whether the new version works. Another relay of the list (a home server, for example) can be down
// on its own, and putting the Worker's previous version back would not bring it up.
import ts from 'typescript';
// The app's own parser: the relays here are the ones the site connects to.
import { ConfigError, parseRelayUrls } from '../../apps/web/app/config.ts';

/** VITE_RELAY_URLS and the relay's production configuration name no relay in common. */
export class PublishedRelayError extends Error {
  override readonly name = 'PublishedRelayError';
}

/** The /health addresses of the relays the site connects to: wss://<host> becomes https://<host>/health. */
export interface RelayHealth {
  /** Of the Worker that deploy.mjs publishes. Never empty. */
  published: readonly string[];
  others: readonly string[];
}

/** The custom domains of a Wrangler configuration (JSON with comments), in lower case. */
function customDomains(configText: string): string[] | PublishedRelayError {
  const { config, error } = ts.parseConfigFileTextToJson('relay.wrangler.jsonc', configText) as { config?: unknown; error?: ts.Diagnostic };
  if (error) return new PublishedRelayError(`relay.wrangler.jsonc does not parse: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
  const routes = (config as { routes?: unknown }).routes;
  if (!Array.isArray(routes)) return [];
  return (routes as { pattern?: unknown; custom_domain?: unknown }[])
    .filter((route) => route.custom_domain === true && typeof route.pattern === 'string')
    .map((route) => (route.pattern as string).toLowerCase());
}

/**
 * The relays of VITE_RELAY_URLS, split into the one this release publishes and the others. A list
 * the app would refuse is the app's ConfigError; a list that names no published relay is a
 * PublishedRelayError, because then no answer could say whether the new version works.
 */
export function relayHealth(relayUrls: unknown, relayConfigText: string): RelayHealth | ConfigError | PublishedRelayError {
  const relays = parseRelayUrls(relayUrls, { insecureAllowed: false });
  if (relays instanceof ConfigError) return relays;
  const domains = customDomains(relayConfigText);
  if (domains instanceof PublishedRelayError) return domains;
  if (domains.length === 0) return new PublishedRelayError('relay.wrangler.jsonc has no custom domain, so the published relay has no address to check');
  const urls = relays.kind === 'absent' ? [] : relays.urls;
  const isPublished = (url: string) => domains.includes(new URL(url).host);
  const health = (list: readonly string[]) => list.map((url) => `https://${new URL(url).host}/health`);
  const published = health(urls.filter(isPublished));
  if (published.length === 0) {
    const ours = domains.map((domain) => `wss://${domain}`).join(', ');
    return new PublishedRelayError(`VITE_RELAY_URLS names no relay this release publishes (${ours}): ${urls.length === 0 ? 'it is empty' : urls.join(', ')}`);
  }
  return { published, others: health(urls.filter((url) => !isPublished(url))) };
}

export interface RelayVerdict {
  /** The published relay's addresses that did not answer. When there is one, the previous version goes back. */
  broken: readonly string[];
  /** Other relays that did not answer: a warning, and nothing else. */
  warnings: readonly string[];
}

/** What to do about the /health addresses that did not answer `ok` after the relay was published. */
export function relayVerdict(health: RelayHealth, silent: readonly string[]): RelayVerdict {
  return {
    broken: health.published.filter((url) => silent.includes(url)),
    warnings: health.others.filter((url) => silent.includes(url)),
  };
}
