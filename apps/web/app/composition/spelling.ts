// The spell check's ports (M4f): the Hunspell engine (@lib/spell-hunspell), this
// person's own words (IndexedDB, @lib/storage-local) and the language a project
// without one is checked in (the app's).
//
// The engine is loaded lazily: its adapter is imported (spell-engine.ts, a chunk of
// its own) on the first open(), which the session makes only when this device's
// switch is on and a LaTeX file is open (features/spelling/hooks.ts). Its worker,
// the .wasm and the dictionary are fetched by that open, never before. While the
// switch is off nothing of it is imported or fetched.
import { SpellUnavailableError, type Ports, type SpellCheckPort } from '@core/application';
import { createIndexedDbPersonalWords } from '@lib/storage-local';
import { spellLanguageFor } from '../features/spelling/language';

/** A SpellCheckPort that imports the engine's adapter on its first open (again after a failed import). */
export function lazySpellCheck(load: () => Promise<{ createHunspellSpellCheck(): SpellCheckPort }> = () => import('./spell-engine')): SpellCheckPort {
  let port: Promise<SpellCheckPort> | null = null;
  return {
    async open(language, opts) {
      port ??= load().then((m) => m.createHunspellSpellCheck());
      let engine: SpellCheckPort;
      try {
        engine = await port;
      } catch (error) {
        port = null;
        throw new SpellUnavailableError(`the spell check engine could not be loaded: ${String(error)}`);
      }
      return engine.open(language, opts);
    },
  };
}

/** The three spell check ports of the page. `uiLanguage`: the language the app was opened in. */
export function spellingPorts(uiLanguage: string): Required<Pick<Ports, 'spellCheck' | 'personalWords' | 'spellLanguage'>> {
  return { spellCheck: lazySpellCheck(), personalWords: createIndexedDbPersonalWords(), spellLanguage: spellLanguageFor(uiLanguage) };
}
