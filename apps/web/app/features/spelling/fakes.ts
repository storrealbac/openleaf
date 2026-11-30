import type { SpellCheckPort, SpellChecker, SpellLanguage } from '@core/application';

/**
 * A SpellCheckPort for the feature stories that are not about spell check: it loads at once
 * and finds every word right, so those stories draw no marks and no note (and look as they
 * did before spell check). The spell check stories use FakeSpellCheck from
 * @core/application/fakes instead.
 */
export const acceptingSpellCheck: SpellCheckPort = {
  open(language: SpellLanguage): Promise<SpellChecker> {
    return Promise.resolve({
      language,
      check: (words) => Promise.resolve(words.map(() => true)),
      suggest: () => Promise.resolve([]),
      close: () => undefined,
    });
  },
};
