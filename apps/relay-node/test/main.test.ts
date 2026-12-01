// Starts the real entry point, src/main.ts, as the Dockerfile and the end-to-end tests do,
// and checks that a wrong setting ends the process before it listens.
import { spawn } from 'node:child_process';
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

interface Outcome { code: number | null; ended: boolean; stdout: string; stderr: string }

/** Runs main.ts with exactly `relayEnv` for the relay's variables; kills it if it is still running after the wait. */
function runMain(relayEnv: Record<string, string>): Promise<Outcome> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const name of RELAY_VARIABLES) delete env[name];
  const child = spawn('node', [MAIN], { env: { ...env, ...relayEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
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
});
