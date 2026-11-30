// What the Zotero stories show: an account, libraries, nested collections, a
// linked file and key reports. Names only: no story holds a key.
import type { BibKeyReport, FileLink, ReferenceAccount, ReferenceLibrary } from '@core/application';
import { STORY_ACCOUNT, STORY_NOW } from '../story-support';
import { collectionTree } from './model';

export const STORY_ZOTERO_ACCOUNT: ReferenceAccount = { userId: '1001', name: STORY_ACCOUNT.name, libraryAccess: true, groupAccess: 'some' };

export const STORY_LIBRARIES: readonly ReferenceLibrary[] = [
  { id: 'user:1001', kind: 'user', name: STORY_ACCOUNT.name },
  { id: 'group:12', kind: 'group', name: 'Analytical Engine reading group' },
  { id: 'group:13', kind: 'group', name: 'Babbage papers (archive)' },
];

export const STORY_COLLECTIONS = collectionTree([
  { id: 'THESIS23', name: 'Thesis', parentId: null },
  { id: 'CHAPTER2', name: 'Chapter 2: Engines', parentId: 'THESIS23' },
  { id: 'FIGURES3', name: 'Figures and tables', parentId: 'CHAPTER2' },
  { id: 'CHAPTER1', name: 'Chapter 1: Looms', parentId: 'THESIS23' },
  { id: 'READING7', name: 'Reading list', parentId: null },
]);

export const NO_WARNINGS: BibKeyReport = { duplicates: [], caseDuplicates: [], generatedLooking: 0 };

/** Eleven duplicate keys (the list is cut after eight), a pair that differs by case, and keys that look made up. */
export const MANY_WARNINGS: BibKeyReport = {
  duplicates: ['lovelace1843', 'babbage1864', 'menabrea1842', 'somerville1834', 'boole1854', 'demorgan1847', 'hopper1952', 'turing1936', 'jacquard1804', 'hollerith1889', 'aiken1944'],
  caseDuplicates: [['Lovelace1843notes', 'lovelace1843notes']],
  generatedLooking: 37,
};

export const STORY_LINK: FileLink = {
  provider: 'zotero',
  libraryId: 'user:1001',
  libraryName: STORY_ACCOUNT.name,
  collectionId: 'THESIS23',
  collectionName: 'Thesis',
  format: 'bibtex',
  version: '4182',
  refreshedAt: STORY_NOW - 3 * 3600 * 1000,
  refreshedBy: 'Bob Babbage',
};
