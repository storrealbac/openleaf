#!/usr/bin/env node
// Prints the site's _headers file: infra/release/_headers.template with the TeX files' origin and
// the relays' origins of this build filled in. Reads the template and its environment only; writes
// nothing. On the day (infra/release/README.md, part B, steps 7 and 10):
//
//   node --env-file=apps/web/.env.production.local infra/release/make-headers.mjs > apps/web/build/client/_headers
//   ... --report-only     Content-Security-Policy-Report-Only instead (the browser reports, blocks nothing)
//
// Fails (exit 1, nothing printed) when VITE_ASSETS_BASE_URL is not https or VITE_RELAY_URLS holds
// anything but wss:// addresses, or when a line or the number of rules exceeds the limits
// (2,000 characters a line, 100 rules: https://developers.cloudflare.com/workers/static-assets/headers/).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const reportOnly = process.argv.includes('--report-only');
const fail = (message) => {
  console.error(`make-headers: ${message}`);
  process.exit(1);
};

/** The origin of an https URL. */
export function texOrigin(value) {
  let url;
  try {
    url = new URL(String(value ?? ''));
  } catch {
    return null;
  }
  return url.protocol === 'https:' ? url.origin : null;
}

/** The origins of a comma-separated list of wss:// URLs, or null when one is not wss://. */
export function relayOrigins(value) {
  const out = [];
  for (const part of String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    let url;
    try {
      url = new URL(part);
    } catch {
      return null;
    }
    if (url.protocol !== 'wss:') return null;
    // CSP source expressions take the wss scheme and host; the path is left out so every room matches.
    if (!out.includes(`wss://${url.host}`)) out.push(`wss://${url.host}`);
  }
  return out;
}

/** The template filled in; throws on a limit. */
export function fill(template, { tex, relays, reportOnly: ro }) {
  const text = template
    .replaceAll('{{CSP_NAME}}', ro ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy')
    .replaceAll('{{TEX_ORIGIN}}', tex)
    .replaceAll('{{RELAY_ORIGINS}}', relays.join(' '))
    .split('\n')
    // An empty relay list leaves two spaces in a row: one is enough (the indent stays).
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
  if (relays === null) fail('VITE_RELAY_URLS holds an address that is not wss://');
  const template = readFileSync(join(import.meta.dirname, '_headers.template'), 'utf8');
  try {
    process.stdout.write(fill(template, { tex, relays, reportOnly }));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
}
