// Prints the RESULT.md numbers from results/bench.json, results/assets.json, results/ondemand.jsonl.
// Usage: node scripts/summarize.mjs [results/bench.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bench = JSON.parse(fs.readFileSync(path.resolve(ROOT, process.argv[2] || 'results/bench.json'), 'utf8'));
const assets = JSON.parse(fs.readFileSync(path.join(ROOT, 'results/assets.json'), 'utf8'));
const od = fs.readFileSync(path.join(ROOT, 'results/ondemand.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const MB = (b) => (b / 1e6).toFixed(1);

const row = (c) => [
  `${c.project}/${c.engine}${c.cpuThrottle !== 1 ? ` @${c.cpuThrottle}x` : ''}${c.browser !== 'chromium' ? ` (${c.browser})` : ''}`,
  c.pages,
  c.cold.initMs, c.cold.ms, c.cold.coldFirstPdfSinceNavigationMs,
  c.warm.medianMs, c.editFull.medianMs, c.editIncremental.medianMs,
  MB(c.cold.bytesTransferred), `${c.cold.remote.requests} (${c.cold.remote.hits200} found, ${MB(c.cold.remote.bytes)} MB)`,
  c.memory ? c.memory.peakDeltaMB : 'n/a', (c.synctexBytes / 1e3).toFixed(0), c.crossOriginIsolated,
  c.contentCheck.textOk && c.contentCheckIncremental.textOk ? 'yes' : `NO ${JSON.stringify(c.contentCheck.expected)}`,
];
console.log('| case | pages | engine init ms | cold compile ms | cold first PDF since navigation ms | warm full ms (median) | edit full ms (median) | edit 1-pass ms (median) | cold bytes MB (raw) | cold on-demand requests | peak PSS delta MB | SyncTeX KB | crossOriginIsolated | content ok |');
console.log('|' + '---|'.repeat(14));
for (const c of [...bench.cases, ...bench.throttled, ...(bench.edge.firefox && !bench.edge.firefox.error ? [bench.edge.firefox] : [])]) console.log('| ' + row(c).join(' | ') + ' |');

console.log('\nPer-command split of the cold compile (ms):');
for (const c of [...bench.cases, ...bench.throttled]) console.log(`- ${c.name}: setup ${Math.round(c.cold.breakdown.setupMs)}; ` + c.cold.breakdown.commands.map((x) => `${x.cmd} ${x.ms}`).join(', '));
console.log('\nPer-command split of the last full edit recompile (ms):');
for (const c of [...bench.cases, ...bench.throttled]) { const r = c.editFull.runs.at(-1); console.log(`- ${c.name}: ` + r.breakdown.commands.map((x) => `${x.cmd} ${x.ms}`).join(', ')); }

console.log('\nAll timings (ms):');
for (const c of [...bench.cases, ...bench.throttled]) console.log(`- ${c.name}: warm [${c.warm.allMs}], edit full [${c.editFull.allMs}], edit 1-pass [${c.editIncremental.allMs}]`);

if (bench.edge.probes) { console.log('\nProbes:'); console.log(JSON.stringify(bench.edge.probes, (k, v) => (k === 'lastBreakdown' ? undefined : v))); }
if (bench.edge.brokenThenGood) { console.log('\nBroken then good:'); console.log(JSON.stringify(bench.edge.brokenThenGood, null, 1)); }
if (bench.edge.firefox) console.log('\nFirefox:', bench.edge.firefox.error || `${bench.edge.firefox.userAgent} ok=${bench.edge.firefox.ok}`);

console.log('\nAssets (MB raw / brotli q9 / gzip 9):');
for (const [n, s] of Object.entries(assets.files)) if (s.raw > 2e5) console.log(`- ${n}: ${MB(s.raw)} / ${MB(s.brotli_q9)} / ${MB(s.gzip_9)}`);

const up = od.filter((e) => e.cache === 'miss');
const ms = up.map((e) => e.upstream_ms).sort((a, b) => a - b);
console.log(`\nUpstream (texlive2026.texlyre.org) fetches ever made: ${up.length}; 200: ${up.filter((e) => e.status === 200).length}; 404: ${up.filter((e) => e.status === 404).length}; bytes ${MB(up.reduce((a, e) => a + e.bytes, 0))} MB; latency median ${ms[ms.length >> 1]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms, total ${ms.reduce((a, b) => a + b, 0)} ms`);
const fmts = {};
for (const e of up) { const k = `${e.fmt}:${e.status}`; fmts[k] = (fmts[k] || 0) + 1; }
console.log('by kpse format:status', JSON.stringify(fmts));
console.log('host:', JSON.stringify(bench.host));
