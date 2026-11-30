// Public API of @core/domain. Signatures are fixed by the plan's "Contracts";
// Task 1 ships stubs that throw Error('not implemented'), Task 2 implements them.
export type {
  CompilePlan,
  Diagnostic,
  EngineKind,
  ImportPlan,
  RunObservation,
  Severity,
  TextEncoding,
  Tool,
} from './types';
export { InvalidPathError, isTextPath, normalizePath } from './paths';
export { decodeText, decodeTextFile, decodeUtf8Strict, encodeText, fingerprint } from './text';
export { parseLatexLog } from './log-parser';
export { detectEngine, detectMainFile, latexmkrcFor } from './detect';
export type { EngineReading, EngineSetting } from './engine';
export { ENGINE_KINDS, LUALATEX_SETTING, readEngine } from './engine';
export { planImport } from './import-plan';
export { nextStep, startPlan } from './compile-plan';
export type { EditorKey, ProjectAccess, RemovedKey } from './access';
export { PRESENCE_COLORS, mergeAccess, parseAccess, presenceColor } from './access';
export { fromBase64url, toBase64url } from './base64url';
export type { FileChange, FileState } from './history';
export { fileChanges } from './history';
export type { CutFrom, EditBefore, TextEdit, TextRange, TrackOp, TrackedChange } from './review';
export { MAX_COMMENT_LENGTH, MAX_DELETED_TEXT_LENGTH, MAX_NAME_LENGTH, MAX_QUOTE_LENGTH, beforeEdit, cutText, trackEdit } from './review';
export type { PdfBox, SourcePlace, SynctexIndex, SynctexOptions, SynctexParse } from './synctex';
export { SYNCTEX_LOOKAHEAD, SYNCTEX_NEAR_PT, SynctexFormatError, parseSynctex, pdfToSource, sourceToPdf, startSynctexParse } from './synctex';
export { pdfPageHeights } from './pdf-pages';
export type { WordCount } from './word-count';
export { countWords } from './word-count';
export type { BibEntry, BibKeyReport } from './bibtex';
export { MAX_VALUE_LENGTH as MAX_BIB_VALUE_LENGTH, checkBibKeys, isGeneratedLookingKey, parseBibEntries, plainBibText } from './bibtex';
export type { FileScan, LabelEntry } from './latex-index';
export { MAX_CONTEXT_LENGTH as MAX_LABEL_CONTEXT_LENGTH, MAX_KEY_LENGTH as MAX_LABEL_KEY_LENGTH, MAX_LABELS_PER_FILE, scanLatex } from './latex-index';
export type { ChatMessage, ChatSegment } from './chat';
export {
  CHAT_FUTURE_MS,
  CHAT_RATE,
  MAX_CHAT_BYTES,
  MAX_CHAT_ID_LENGTH,
  MAX_CHAT_MESSAGES,
  MAX_CHAT_MESSAGE_LENGTH,
  chatMessageBytes,
  chatOrder,
  chatProblem,
  chatSegments,
  chatView,
  parseChatMessage,
  unread,
  withinRate,
} from './chat';
export type { SpellWord } from './spell-text';
export { MAX_SPELL_WORD_LENGTH, spellWords } from './spell-text';
export type { ListFilter, ListSort, ListedProject, Organization, Tag } from './project-list';
export {
  EMPTY_ORGANIZATION,
  MAX_ID_LENGTH as MAX_ORGANIZATION_ID_LENGTH,
  MAX_KEYS_PER_LIST,
  MAX_LISTED_NAME_LENGTH,
  MAX_TAGS,
  MAX_TAGS_PER_PROJECT,
  MAX_TAG_NAME_LENGTH,
  TAG_COLORS,
  compareNames,
  counts,
  cutName,
  foldName,
  matchesQuery,
  parseOrganization,
  projectKey,
  sameOrganization,
  tagName,
  visibleProjects,
  withKeyMoved,
  withProjectForgotten,
  withProjectsArchived,
  withProjectsTagged,
  withProjectsTrashed,
  withTag,
  withTagChanged,
  withoutTag,
  withProjectLeft,
  withProjectRejoined,
} from './project-list';
export type { PersonalData } from './personal-data';
export {
  EMPTY_PERSONAL_DATA,
  MAX_SYNCED_WORDS,
  MAX_SYNCED_WORD_LENGTH,
  PERSONAL_DATA_FORMAT,
  isPersonalWord,
  mergePersonalData,
  parsePersonalData,
  personalDataDocument,
  personalDataFormat,
  samePersonalData,
  shareablePersonalData,
} from './personal-data';
export type { SourceChange, Tabular, TabularCell, TabularColumn, TabularEdit, TabularRow, TabularUnsupported } from './tabular';
export { MAX_SPEC_ITEMS, MAX_TABULAR_COLUMNS, MAX_TABULAR_ROWS, editTabular, parseTabular } from './tabular';
export type { RichNode, RichPasteResult } from './rich-paste';
export { MAX_PASTE_DEPTH, MAX_PASTE_ITEMS, MAX_PASTE_TEXT, escapeLatex, richToLatex } from './rich-paste';
