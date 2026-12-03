import { execFileSync } from 'node:child_process';
import { spanishMarkers } from '../language/english.js';

const [range] = process.argv.slice(2);
const texts = [];
if (process.env.PR_TITLE !== undefined) texts.push({ where: 'pull request title', text: process.env.PR_TITLE });
if (process.env.PR_BODY !== undefined) texts.push({ where: 'pull request description', text: process.env.PR_BODY });
if (range) {
  const log = execFileSync('git', ['log', '--no-merges', '--format=%h%x00%B%x1e', range], { encoding: 'utf8' });
  for (const entry of log.split('\x1e')) {
    const [hash, message] = entry.trim().split('\x00');
    if (hash) texts.push({ where: `commit ${hash}`, text: message ?? '' });
  }
}

const failures = texts.map((t) => ({ ...t, markers: spanishMarkers(t.text) })).filter((t) => t.markers.length > 0);
for (const f of failures) console.error(`${f.where} is not in English (found: ${f.markers.join(', ')}).`);
if (failures.length > 0) {
  console.error('Commits, pull requests and everything else written in the repository are in English (AGENTS.md).');
  process.exit(1);
}
console.log(`${texts.length} text(s) checked: English.`);
