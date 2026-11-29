import { describe, expect, it } from 'vitest';
import { formatTable, selectLayers } from './layers';

describe('selectLayers', () => {
  it('runs every layer but the corpus by default, in order', () => {
    expect(selectLayers([]).map((l) => l.name)).toEqual(['static', 'core', 'adapters', 'components', 'e2e']);
  });

  it('adds the corpus with --full', () => {
    expect(selectLayers(['--full']).map((l) => l.name)).toEqual([
      'static',
      'core',
      'adapters',
      'components',
      'e2e',
      'corpus',
    ]);
  });

  it('runs named layers only, in canonical order', () => {
    expect(selectLayers(['e2e', 'static']).map((l) => l.name)).toEqual(['static', 'e2e']);
    expect(selectLayers(['corpus']).map((l) => l.name)).toEqual(['corpus']);
  });

  it('rejects an unknown layer', () => {
    expect(() => selectLayers(['unit'])).toThrow(/unknown layer "unit"/);
  });
});

describe('formatTable', () => {
  it('prints one aligned row per layer', () => {
    const table = formatTable([
      { name: 'static', status: 'PASS', ms: 1234 },
      { name: 'components', status: 'FAIL', ms: 50, note: 'failed: storybook tests' },
    ]);
    expect(table.split('\n')).toEqual([
      'layer       status  duration  note',
      '----------  ------  --------  -----------------------',
      'static      PASS    1.2 s',
      'components  FAIL    0.1 s     failed: storybook tests',
    ]);
  });
});
