// Starts the Node relay. Settings come from the environment:
//   PORT                (default 8788)
//   HOST                (default 0.0.0.0)
//   ALLOWED_ORIGINS     comma-separated exact origins, "*" for any
//                       (default http://localhost:5200,http://localhost:5201,http://localhost:5203)
//   TRUST_PROXY_HEADER  header with the client address when behind a proxy or tunnel,
//                       e.g. x-forwarded-for or cf-connecting-ip (default: none)
//   HEARTBEAT_MS        ping interval for dead-socket detection (default 30000)
// The only log lines are start and stop. They never contain a room id, an address or a frame.
import { DEFAULT_HEARTBEAT_MS, DEFAULT_PORT, createRelay, parseOrigins } from './relay.ts';

const port = Number(process.env['PORT'] || DEFAULT_PORT);
const relay = createRelay({
  allowedOrigins: parseOrigins(process.env['ALLOWED_ORIGINS']),
  ...(process.env['TRUST_PROXY_HEADER'] ? { trustProxyHeader: process.env['TRUST_PROXY_HEADER'] } : {}),
  heartbeatMs: Number(process.env['HEARTBEAT_MS'] || DEFAULT_HEARTBEAT_MS),
});

const listening = await relay.listen(port, process.env['HOST'] || '0.0.0.0');
console.log(`relay listening on port ${listening}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void relay.close().then(() => {
      console.log('relay stopped');
      process.exit(0);
    });
  });
}
