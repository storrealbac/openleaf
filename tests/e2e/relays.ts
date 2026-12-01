import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../../apps/relay-node/src/main.ts', import.meta.url));

export const RELAY_PORTS: readonly number[] = (process.env['RELAY_PORTS'] ?? '8788,8789').split(',').map((p) => Number(p.trim()));

const children = new Set<ChildProcess>();

function killAll(): void {
  for (const child of children) {
    try {
      child.kill('SIGKILL');
    } catch {}
  }
  children.clear();
}
process.once('exit', killAll);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    killAll();
    process.kill(process.pid, signal);
  });
}

async function healthy(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1_000) });
    return res.ok && (await res.text()).trim() === 'ok';
  } catch {
    return false;
  }
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

class Relay {
  private child: ChildProcess | null = null;
  private log = '';

  constructor(
    readonly port: number,
    private readonly origin: string,
  ) {}

  get url(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  get running(): boolean {
    return this.child !== null;
  }

  async start(): Promise<void> {
    if (this.child) return;
    if (await healthy(this.port)) throw new Error(`port ${this.port} already has a relay (left from an earlier run?); stop it first`);
    this.log = '';
    const child = spawn(process.execPath, [MAIN], {
      env: { ...process.env, PORT: String(this.port), HOST: '127.0.0.1', ALLOWED_ORIGINS: this.origin, HEARTBEAT_MS: '5000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => (this.log += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (this.log += chunk.toString()));
    let exited = false;
    child.once('exit', () => {
      exited = true;
      children.delete(child);
      if (this.child === child) this.child = null;
    });
    for (let i = 0; i < 150; i++) {
      if (exited) throw new Error(`relay on port ${this.port} exited at start:\n${this.log}`);
      if (await healthy(this.port)) return;
      await pause(100);
    }
    await this.kill();
    throw new Error(`relay on port ${this.port} did not answer /health within 15 s:\n${this.log}`);
  }

  async kill(signal: NodeJS.Signals = 'SIGKILL'): Promise<void> {
    const child = this.child;
    if (!child) return;
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill(signal);
    await Promise.race([gone, pause(5_000)]);
    if (this.child === child) {
      child.kill('SIGKILL');
      await gone;
    }
  }
}

export interface Relays {
  readonly urls: readonly string[];
  readonly ports: readonly number[];
  start(index: number): Promise<void>;
  kill(index: number): Promise<void>;
  stopAll(): Promise<void>;
}

export async function startRelays(origin: string): Promise<Relays> {
  const relays = RELAY_PORTS.map((port) => new Relay(port, origin));
  const handle: Relays = {
    urls: relays.map((r) => r.url),
    ports: relays.map((r) => r.port),
    async start(index) {
      await relays[index]?.start();
    },
    async kill(index) {
      await relays[index]?.kill();
    },
    async stopAll() {
      await Promise.all(relays.map((r) => r.kill('SIGTERM')));
    },
  };
  try {
    for (const r of relays) await r.start();
  } catch (error) {
    await handle.stopAll();
    throw error;
  }
  return handle;
}
