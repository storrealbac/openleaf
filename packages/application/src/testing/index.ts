// @core/application/testing: fakes for every port and one contract suite per port.
// A contract suite is a function that takes a factory for the adapter under test
// and registers Vitest tests. Each fake here passes its own suite; a real adapter
// in libs/ proves itself by passing the same suite.
export * from './fakes';

export { compilerContract, type CompilerContractOptions } from './contracts/compiler';
export { projectStoreContract, PROJECT_STORE_REMOTE_CASES } from './contracts/project-store';
export { projectDocumentContract } from './contracts/project-document';
export { PROJECT_DOCUMENT_VERSION_CASES } from './contracts/project-document-versions';
export { archiveContract, type ArchiveContractOptions } from './contracts/archive';
export { cryptoContract } from './contracts/crypto';
export { authContract, type AuthHarness } from './contracts/auth';
export { remoteProjectStoreContract, type RemoteStoreHarness } from './contracts/remote-store';
export type { ContractOptions } from './contracts/helpers';
