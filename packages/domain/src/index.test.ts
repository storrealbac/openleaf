import { describe, expect, it } from 'vitest';
import * as domain from './index';

describe('@core/domain public API', () => {
  it('exports every contract function', () => {
    const names = [
      'normalizePath',
      'isTextPath',
      'decodeUtf8Strict',
      'fingerprint',
      'parseLatexLog',
      'detectMainFile',
      'detectEngine',
      'planImport',
      'latexmkrcFor',
      'startPlan',
      'nextStep',
      'mergeAccess',
      'parseAccess',
      'presenceColor',
      'fileChanges',
      'trackEdit',
      'beforeEdit',
      'cutText',
      'parseSynctex',
      'startSynctexParse',
      'sourceToPdf',
      'pdfToSource',
      'pdfPageHeights',
      'countWords',
      'parseBibEntries',
      'checkBibKeys',
      'isGeneratedLookingKey',
      'plainBibText',
      'scanLatex',
      'chatSegments',
      'chatProblem',
      'withinRate',
      'unread',
      'chatView',
      'chatOrder',
      'parseChatMessage',
      'SynctexFormatError',
      'InvalidPathError',
    ] as const;
    for (const name of names) expect(typeof domain[name], name).toBe('function');
  });
});
