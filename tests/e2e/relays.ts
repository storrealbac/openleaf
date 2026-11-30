// The two Node relays of e2e 40 to 52 (apps/relay-node), owned by the specs: e2e 47
// kills and restarts them, so they are not Playwright web servers. Each spec starts
// them in beforeEach and stops them in afterEach; a process exit, Ctrl+C or a
// crashed worker also kills whatever is still running (see `children`).
//
// Each relay listens on 127.0.0.1 and accepts exactly the end-to-end origin
// (http://127.0.0.1:<E2E_PORT>), as a deployed relay accepts only its site.
// RELAY_PORTS moves them (default 8788,8789).
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAIN = fileURLToPath(new URL('../../apps/relay-node/src/main.ts', import.meta.url));

export const RELAY_PORTS: readonly number[] = (process.env['RELAY_PORTS'] ?? '8788,8789').split(',').map((p) => Number(p.trim()));

/** Every relay process this worker started and has not seen exit. */
const children = new Set<ChildProcess>();

function killAll(): void {
  for (const child of children) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
  children.clear();
}
process.once('exit', killAll);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    killAll();
    // The listener is gone now (once): the signal again gets whatever handling the process had without it.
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

/** One relay process. */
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
    // A relay left over from an earlier run would accept other origins and hold old rooms: refuse to share the port.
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

  /** Ends the process at once, as when the machine running it dies: its sockets drop without a close frame. */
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
  /** ws:// base URLs, for the pages (window.__collabRelays). */
  readonly urls: readonly string[];
  readonly ports: readonly number[];
  start(index: number): Promise<void>;
  kill(index: number): Promise<void>;
  /** Stops every relay still running. Safe to call twice. */
  stopAll(): Promise<void>;
}

/** Starts both relays, accepting only `origin`. Stop them with stopAll(), in a finally or afterEach. */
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
