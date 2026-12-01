#!/usr/bin/env node
import { copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const client = resolve(import.meta.dirname, '..', 'build', 'client');
copyFileSync(join(client, '__spa-fallback.html'), join(client, '404.html'));
console.log('404.html written');
