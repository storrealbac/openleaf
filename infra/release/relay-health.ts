import ts from 'typescript';
import { ConfigError, parseRelayUrls } from '../../apps/web/app/config.ts';

export class PublishedRelayError extends Error {
  override readonly name = 'PublishedRelayError';
}

export interface RelayHealth {
  published: readonly string[];
  others: readonly string[];
}

function customDomains(configText: string): string[] | PublishedRelayError {
  const { config, error } = ts.parseConfigFileTextToJson('relay.wrangler.jsonc', configText) as { config?: unknown; error?: ts.Diagnostic };
  if (error) return new PublishedRelayError(`relay.wrangler.jsonc does not parse: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
  const routes = (config as { routes?: unknown }).routes;
  if (!Array.isArray(routes)) return [];
  return (routes as { pattern?: unknown; custom_domain?: unknown }[])
    .filter((route) => route.custom_domain === true && typeof route.pattern === 'string')
    .map((route) => (route.pattern as string).toLowerCase());
}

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
  broken: readonly string[];
  warnings: readonly string[];
}

export function relayVerdict(health: RelayHealth, silent: readonly string[]): RelayVerdict {
  return {
    broken: health.published.filter((url) => silent.includes(url)),
    warnings: health.others.filter((url) => silent.includes(url)),
  };
}
