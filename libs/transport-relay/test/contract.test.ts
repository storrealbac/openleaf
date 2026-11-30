import { collabTransportContract } from '@core/application/testing';
import { createRelayTransport } from '../src/index';
import { harnessOf, ScriptedRelays } from './scripted-relays';

collabTransportContract(() => {
  const relays = new ScriptedRelays(['wss://relay-a.test', 'ws://relay-b.test:8789']);
  return harnessOf(relays, createRelayTransport({ relays: relays.urls, webSocket: relays.WebSocket }));
});
