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
    ] as const;
    for (const name of names) expect(typeof domain[name], name).toBe('function');
  });

  it('exports InvalidPathError as an Error subclass', () => {
    expect(new domain.InvalidPathError('x')).toBeInstanceOf(Error);
  });
});
