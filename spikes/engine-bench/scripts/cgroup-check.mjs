// Prints the cgroup of every process under this node process while a browser is open.
import { chromium } from 'playwright';
import fs from 'node:fs';

const b = await chromium.launch();
const p = await (await b.newContext()).newPage();
await p.goto('http://localhost:5181/');
const kids = [];
for (const d of fs.readdirSync('/proc')) {
  if (!/^\d+$/.test(d)) continue;
  try {
    const cmd = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0')[0];
    if (cmd.includes('ms-playwright')) kids.push([d, cmd.split('/').pop(), fs.readFileSync(`/proc/${d}/cgroup`, 'utf8').trim()]);
  } catch {}
}
console.log('self', fs.readFileSync('/proc/self/cgroup', 'utf8').trim());
for (const k of kids) console.log(k.join('  '));
await b.close();
