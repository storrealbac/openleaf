import { relayContract } from '../src/testing/relay-contract';
import { startInProcessRelay } from './in-process-relay';

relayContract(startInProcessRelay);
