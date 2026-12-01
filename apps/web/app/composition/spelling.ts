import { SpellUnavailableError, type Ports, type SpellCheckPort } from '@core/application';
import { createIndexedDbPersonalWords } from '@lib/storage-local';
import { spellLanguageFor } from '../features/spelling/language';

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

export function spellingPorts(uiLanguage: string): Required<Pick<Ports, 'spellCheck' | 'personalWords' | 'spellLanguage'>> {
  return { spellCheck: lazySpellCheck(), personalWords: createIndexedDbPersonalWords(), spellLanguage: spellLanguageFor(uiLanguage) };
}
