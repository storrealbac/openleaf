#!/usr/bin/env node
// After `react-router build`: writes build/client/404.html, the page a static host
// serves (with status 404) for a path that is no file and no rewrite in
// public/_redirects. It is the SPA shell, so the app boots there and its catch-all
// route shows the "not found" page in the visitor's language.
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const client = resolve(import.meta.dirname, '..', 'build', 'client');
copyFileSync(join(client, '__spa-fallback.html'), join(client, '404.html'));
console.log('404.html written');
