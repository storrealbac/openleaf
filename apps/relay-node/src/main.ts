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
