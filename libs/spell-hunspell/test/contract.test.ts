// The SpellCheckPort contract with the real engine, the real dictionaries and real workers, in
// headless Chromium. SPELL_SAMPLES hold for every dictionary as shipped: none is replaced.
import { spellCheckContract } from '@core/application/testing';
import { hunspellHarness } from './harness';

spellCheckContract(() => hunspellHarness(), { timeoutMs: 60_000 });
