import type { Ports } from '../index';
import { MemoryChatDocumentFactory } from '../features/chat/testing/memory-chat-document';
import { UnavailableSpellCheck } from '../features/spelling/testing/fake-spell-check';
import { MemoryPersonalWords } from '../features/spelling/testing/memory-personal-words';
import { MemoryOrganization } from '../features/project-list/testing/memory-organization';
import { MemoryPersonalSyncStore } from '../features/personal-sync/testing/memory-personal-sync-store';

export type InMemoryPorts = Pick<Ports, 'spellCheck' | 'personalWords' | 'spellLanguage' | 'organization' | 'chats' | 'personalRemote' | 'personalSyncStore'>;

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
