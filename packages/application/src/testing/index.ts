// @core/application/testing: fakes for every port and one contract suite per port.
// A contract suite is a function that takes a factory for the adapter under test
// and registers Vitest tests. Each fake here passes its own suite; a real adapter
// in libs/ proves itself by passing the same suite.
export * from './fakes';

export { compilerContract, type CompilerContractOptions } from '../features/compile/testing/compiler-contract';
export { projectStoreChatContract, PROJECT_STORE_CHAT_CASES } from '../shared/testing/contracts/project-store';
export { projectStoreContract, PROJECT_STORE_ACCESS_CASES, PROJECT_STORE_COMPILE_CASES, PROJECT_STORE_OWNER_CASES, PROJECT_STORE_LINK_CASES, PROJECT_STORE_ROLE_CASES, PROJECT_STORE_REMOTE_CASES } from '../shared/testing/contracts/project-store';
export { projectDocumentContract, type ProjectDocumentContractOptions } from '../shared/testing/contracts/project-document';
export { PROJECT_DOCUMENT_VERSION_CASES } from '../shared/testing/contracts/project-document-versions';
export { PROJECT_DOCUMENT_LIVE_CASES } from '../shared/testing/contracts/project-document-live';
export { PROJECT_DOCUMENT_HISTORY_CASES } from '../shared/testing/contracts/project-document-history';
export { PROJECT_DOCUMENT_REVIEW_CASES, type EditText } from '../shared/testing/contracts/project-document-review';
export { PROJECT_DOCUMENT_LINK_CASES, sampleLink } from '../shared/testing/contracts/project-document-links';
export { PROJECT_DOCUMENT_SPELL_CASES } from '../shared/testing/contracts/project-document-spell';
export { ARCHIVE_GZIP_CASES, archiveContract, type ArchiveContractOptions } from '../shared/testing/contracts/archive';
export { cryptoContract, CRYPTO_COLLAB_CASES } from '../shared/testing/contracts/crypto';
export { authContract, type AuthHarness } from '../shared/testing/contracts/auth';
export { remoteProjectStoreContract, REMOTE_STORE_CAN_EDIT_CASES, REMOTE_STORE_OWNER_CASES, type RemoteStoreHarness } from '../shared/testing/contracts/remote-store';
export { collabTransportContract, COLLAB_TRANSPORT_CASES, type CollabTransportHarness } from '../features/collab/testing/collab-transport-contract';
export { sharingContract, SHARING_CASES, type SharingHarness } from '../features/collab/testing/sharing-contract';
export { referenceSourceContract, REFERENCE_SOURCE_CASES, type ReferenceSourceHarness } from '../features/references/testing/reference-source-contract';
export { fakeReferenceHarness } from '../features/references/testing/fake-reference-harness';
export { spellCheckContract, SPELL_CHECK_CASES, SPELL_SAMPLES, type SpellCheckHarness, type SpellSample } from '../features/spelling/testing/spell-check-contract';
export { personalWordsContract, PERSONAL_WORDS_CASES, type PersonalWordsHarness } from '../features/spelling/testing/personal-words-contract';
export { organizationContract, ORGANIZATION_CASES, type OrganizationHarness } from '../features/project-list/testing/organization-contract';
export { chatDocumentContract, CHAT_DOCUMENT_CASES } from '../features/chat/testing/chat-document-contract';
export type { ContractOptions } from '../shared/testing/contracts/helpers';
export { personalRemoteContract, personalSyncStoreContract, PERSONAL_REMOTE_CASES, PERSONAL_SYNC_STORE_CASES, type PersonalRemoteHarness, type PersonalSyncStoreHarness } from '../features/personal-sync/testing/personal-remote-contract';
