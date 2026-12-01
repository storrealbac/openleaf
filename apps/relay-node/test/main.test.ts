// Starts the real entry point, src/main.ts, as the Dockerfile and the end-to-end tests do,
// and checks that a wrong setting ends the process before it listens.
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const RELAY_VARIABLES = ['PORT', 'HOST', 'ALLOWED_ORIGINS', 'TRUST_PROXY_HEADER', 'HEARTBEAT_MS'];
/** A process that has not ended by then is taken to be listening. */
const END_WITHIN_MS = 10_000;

/** A port nothing listens on right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('no port');
  return address.port;
}

/** The status a WebSocket request to a room gets, or null when nothing answers there. */
function upgradeStatus(port: number, origin: string): Promise<number | null> {
  return new Promise((resolve) => {
    const asked = request({
      host: '127.0.0.1',
      port,
      path: `/r/room-${'x'.repeat(20)}`,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: origin },
    });
    asked.on('error', () => resolve(null));
    asked.on('upgrade', (answer, socket) => {
      socket.destroy();
      resolve(answer.statusCode ?? 0);
    });
    asked.on('response', (answer) => {
      answer.resume();
      resolve(answer.statusCode ?? 0);
    });
    asked.end();
  });
}

interface Outcome { code: number | null; ended: boolean; stdout: string; stderr: string }

/** Runs main.ts with exactly `relayEnv` for the relay's variables; kills it if it is still running after the wait. `whileUp` runs once it listens, and then it is stopped. */
function runMain(relayEnv: Record<string, string>, whileUp?: () => Promise<void>): Promise<Outcome> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of RELAY_VARIABLES) delete env[name];
  const child = spawn('node', [MAIN], { env: { ...env, ...relayEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let up = false;
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
    if (up || whileUp === undefined || !stdout.includes('listening')) return;
    up = true;
    void whileUp().finally(() => child.kill('SIGTERM'));
  });
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: null, ended: false, stdout, stderr });
    }, END_WITHIN_MS);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, ended: true, stdout, stderr });
    });
  });
}

describe('main.ts', { timeout: END_WITHIN_MS + 5_000 }, () => {
  it('stops with RelayEnvError naming PORT when PORT is not a port, before it listens', async () => {
    const outcome = await runMain({ PORT: 'abc', HOST: '127.0.0.1', ALLOWED_ORIGINS: 'https://openleaf.seba.zip' });
    expect(outcome.ended).toBe(true);
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(/^RelayEnvError: PORT /m);
    expect(outcome.stdout).not.toContain('listening');
  });

  it('stops with RelayEnvError naming ALLOWED_ORIGINS when it is not set, before it listens', async () => {
    const port = await freePort();
    const outcome = await runMain({ PORT: String(port), HOST: '127.0.0.1' });
    expect(outcome.ended).toBe(true);
    expect(outcome.code).not.toBe(0);
    expect(outcome.stderr).toMatch(/^RelayEnvError: ALLOWED_ORIGINS /m);
    expect(outcome.stdout).not.toContain('listening');
  });

  it('with TRUST_PROXY_HEADER, refuses connections without that header and says so once on stderr', async () => {
    const port = await freePort();
    const origin = 'https://openleaf.seba.zip';
    const statuses: (number | null)[] = [];
    const outcome = await runMain({ PORT: String(port), HOST: '127.0.0.1', ALLOWED_ORIGINS: origin, TRUST_PROXY_HEADER: 'cf-connecting-ip' }, async () => {
      for (let i = 0; i < 3; i++) statuses.push(await upgradeStatus(port, origin));
    });
    expect(statuses).toEqual([400, 400, 400]);
    expect(outcome.stderr.match(/cf-connecting-ip/g)).toHaveLength(1);
    expect(outcome.stderr).not.toContain('room-');
    expect(outcome.stdout).toMatch(/^relay listening on port \d+\nrelay stopped\n$/);
  });
});
