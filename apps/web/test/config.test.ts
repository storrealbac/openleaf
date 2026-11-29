import { describe, expect, it } from 'vitest';
import config from '../react-router.config';

describe('web app build config', () => {
  it('builds static files only, prerendering the landing page', () => {
    expect(config.ssr).toBe(false);
    expect(config.prerender).toContain('/');
  });
});
