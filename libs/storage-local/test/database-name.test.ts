import { describe, expect, it } from 'vitest';
import { DEFAULT_DB_NAME } from '../src/index';

describe('the default database', () => {
  // Every user's projects live in this database: another name would hide them all.
  it('uses a neutral default database name, free of any product name', () => {
    expect(DEFAULT_DB_NAME).toBe('latex-projects');
  });
});
