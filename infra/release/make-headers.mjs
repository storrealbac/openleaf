#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError, parseRelayUrls } from '../../apps/web/app/config.ts';

const reportOnly = process.argv.includes('--report-only');
const fail = (message) => {
  console.error(`make-headers: ${message}`);
  process.exit(1);
};

export function texOrigin(value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    return null;
  }
  return url.protocol === 'https:' ? url.origin : null;
}

export function relayOrigins(value) {
  const relays = parseRelayUrls(value, { insecureAllowed: false });
  if (relays instanceof ConfigError) return relays;
  return relays.kind === 'absent' ? [] : relays.urls.map((u) => `wss://${new URL(u).host}`);
}

export function fill(template, { tex, relays, reportOnly: ro }) {
  const text = template
    .replaceAll('{{CSP_NAME}}', ro ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy')
    .replaceAll('{{TEX_ORIGIN}}', tex)
    .replaceAll('{{RELAY_ORIGINS}}', relays.join(' '))
    .split('\n')
    .map((line) => line.replace(/^(\s*)(.*)$/, (_, indent, rest) => indent + rest.replace(/ {2,}/g, ' ')))
    .join('\n');
  const long = text.split('\n').find((line) => line.length > 2000);
  if (long) throw new Error(`a line has ${long.length} characters (Workers static assets allow 2,000): ${long.slice(0, 60)}...`);
  const rules = text.split('\n').filter((line) => /^\//.test(line)).length;
  if (rules > 100) throw new Error(`${rules} rules (Workers static assets allow 100)`);
  if (/\{\{/.test(text)) throw new Error('a placeholder is left');
  return text;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const tex = texOrigin(process.env.VITE_ASSETS_BASE_URL);
  if (!tex) fail('VITE_ASSETS_BASE_URL is unset or not an https:// address');
  const relays = relayOrigins(process.env.VITE_RELAY_URLS);
  if (relays instanceof ConfigError) fail(String(relays));
  const template = readFileSync(join(import.meta.dirname, '_headers.template'), 'utf8');
  try {
    process.stdout.write(fill(template, { tex, relays, reportOnly }));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
