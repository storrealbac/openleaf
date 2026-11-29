// @core/application/testing: fakes for every port and one contract suite per port.
// A contract suite is a function that takes a factory for the adapter under test
// and registers Vitest tests. Each fake here passes its own suite; a real adapter
// in libs/ proves itself by passing the same suite.
export { FakeCompiler, type FakeCompilerOptions } from './fake-compiler';
export { MemoryProjectStore } from './memory-project-store';
export { MemoryProjectDocumentPort, type MemoryProjectDocument } from './memory-project-document';
export { FakeArchive } from './fake-archive';
export { FakeCrypto, sha256Hex } from './fake-crypto';
export { onePagePdf } from './pdf';
export { readStoredZip, writeStoredZip, crc32 } from './zip-format';

export { compilerContract, type CompilerContractOptions } from './contracts/compiler';
export { projectStoreContract } from './contracts/project-store';
export { projectDocumentContract } from './contracts/project-document';
export { archiveContract, type ArchiveContractOptions } from './contracts/archive';
export { cryptoContract } from './contracts/crypto';
