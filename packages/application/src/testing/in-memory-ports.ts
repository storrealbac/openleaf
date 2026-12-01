import type { Ports } from '../index';
import { MemoryChatDocumentFactory } from '../features/chat/testing/memory-chat-document';
import { UnavailableSpellCheck } from '../features/spelling/testing/fake-spell-check';
import { MemoryPersonalWords } from '../features/spelling/testing/memory-personal-words';
import { MemoryOrganization } from '../features/project-list/testing/memory-organization';
import { MemoryPersonalSyncStore } from '../features/personal-sync/testing/memory-personal-sync-store';

/** The members of Ports that a page without this device's storage or Google Drive still has to pass. */
export type InMemoryPorts = Pick<Ports, 'spellCheck' | 'personalWords' | 'spellLanguage' | 'organization' | 'chats' | 'personalRemote' | 'personalSyncStore'>;

/*
 * Fresh in-memory ports for those members, for the self-test page and for tests
 * that are not about them: no spell check engine (switching it on gives
 * 'unavailable'), personal words, tags, archive, trash and the personal sync's
 * choice kept as long as the app, the chat in the in-memory ChatDocument (whose
 * bytes only this factory reads), no Google Drive for the personal sync, and
 * American English for a project without a language. This is what createApp
 * put in their place by itself before the ports were required; a composition
 * now says so.
 */
export function inMemoryPorts(): InMemoryPorts {
  return {
    spellCheck: new UnavailableSpellCheck(),
    personalWords: new MemoryPersonalWords(),
    spellLanguage: 'en-US',
    organization: new MemoryOrganization(),
    chats: new MemoryChatDocumentFactory(),
    personalRemote: null,
    personalSyncStore: new MemoryPersonalSyncStore(),
  };
}
