// Starts the Node relay. Settings come from the environment and are read once, here, by
// parseRelayEnv (src/env.ts):
//   ALLOWED_ORIGINS     required: comma-separated exact origins (https://openleaf.seba.zip),
//                       or "*" for any. No default: without it the relay does not start.
//   PORT                whole number from 1 to 65535 (default 8788)
//   HOST                listening address (default 0.0.0.0)
//   TRUST_PROXY_HEADER  header with the client address when behind a proxy or tunnel,
//                       e.g. x-forwarded-for or cf-connecting-ip (default: none, the TCP peer).
//                       A connection without that header is refused with HTTP 400.
//   HEARTBEAT_MS        ping interval for dead-socket detection, at least 1000 (default 30000)
// A variable that is set but empty, or any wrong value, stops the process before it listens:
// it prints "RelayEnvError: <which variable and why>" on stderr and exits with status 1.
// The only other log lines are start, stop and, once a minute at most and on stderr, a refused
// connection without the trusted header. They never contain a room id, an address or a frame.
import { RelayEnvError, parseRelayEnv, type RelayEnv } from './env.ts';
import { createRelay } from './relay.ts';

let settings: RelayEnv;
try {
  settings = parseRelayEnv(process.env);
} catch (error) {
  if (!(error instanceof RelayEnvError)) throw error;
  console.error(`RelayEnvError: ${error.message}`);
  process.exit(1);
}

const { port, host, ...options } = settings;
const relay = createRelay({ ...options, report: (line) => console.error(line) });

const listening = await relay.listen(port, host);
console.log(`relay listening on port ${listening}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void relay.close().then(() => {
      console.log('relay stopped');
      process.exit(0);
    });
  });
}
