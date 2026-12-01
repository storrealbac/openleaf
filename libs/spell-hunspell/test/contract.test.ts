import { spellCheckContract } from '@core/application/testing';
import { hunspellHarness } from './harness';

spellCheckContract(() => hunspellHarness(), { timeoutMs: 60_000 });
