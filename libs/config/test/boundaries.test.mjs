// Proves the hexagon's import rules. Each fixture is linted as if it lived at
// the given place in the repository, with the repository's real ESLint config.
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const eslint = new ESLint({ cwd: root });

async function boundaryErrors(fixture, pretendPath) {
  const code = await readFile(join(here, 'fixtures', fixture), 'utf8');
  const [result] = await eslint.lintText(code, { filePath: join(root, pretendPath) });
  if (!result) throw new Error('ESLint returned no result');
  const fatal = result.messages.filter((m) => m.fatal);
  if (fatal.length > 0) throw new Error(fatal.map((m) => m.message).join('\n'));
  return result.messages.filter((m) => m.ruleId === 'openleaf/boundaries');
}

// The first call loads ESLint, the TypeScript parser and the repository's whole configuration:
// about 5 s on a busy machine, which is the default limit of a test. Every test here may be
// that first call, so each gets time for it.
describe('import boundaries', { timeout: 30_000 }, () => {
  it('fails when packages/ imports @lib/ui', async () => {
    const errors = await boundaryErrors('packages-imports-ui.ts', 'packages/domain/src/fixture.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('@lib/ui');
  });

  it('fails when libs/editor imports @lib/pdf-viewer', async () => {
    const errors = await boundaryErrors('editor-imports-pdf-viewer.ts', 'libs/editor/src/fixture.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('pdf-viewer');
  });

  it('passes when libs/editor imports @lib/ui', async () => {
    const errors = await boundaryErrors('editor-imports-ui.ts', 'libs/editor/src/fixture.ts');
    expect(errors).toEqual([]);
  });

  it('fails when libs/editor reaches another adapter by a relative path', async () => {
    const errors = await boundaryErrors(
      'editor-imports-pdf-viewer-relative.ts',
      'libs/editor/src/fixture.ts',
    );
    expect(errors).toHaveLength(1);
  });

  it('fails when the domain imports the application layer', async () => {
    const errors = await boundaryErrors('domain-imports-application.ts', 'packages/domain/src/fixture.ts');
    expect(errors).toHaveLength(1);
  });

  it('passes when the application layer imports the domain', async () => {
    const errors = await boundaryErrors(
      'application-imports-domain.ts',
      'packages/application/src/fixture.ts',
    );
    expect(errors).toEqual([]);
  });

  it('fails when packages/ imports a vendor package', async () => {
    const errors = await boundaryErrors('packages-imports-react.ts', 'packages/domain/src/fixture.ts');
    expect(errors).toHaveLength(1);
  });

  it('passes when a slice of a package imports vitest in its testing/ folder', async () => {
    const errors = await boundaryErrors(
      'slice-imports-vitest.ts',
      'packages/application/src/features/compile/testing/compiler-contract.ts',
    );
    expect(errors).toEqual([]);
  });

  it('fails when a slice of a package imports vitest outside its testing/ folder', async () => {
    for (const path of [
      'packages/application/src/features/compile/compile-loop.ts',
      'packages/application/src/features/testing-tools/fixture.ts',
    ]) {
      const errors = await boundaryErrors('slice-imports-vitest.ts', path);
      expect(errors, path).toHaveLength(1);
      expect(errors[0]?.message).toContain('vitest');
    }
  });

  it('passes when libs/transport-relay imports @core/relay-core', async () => {
    const errors = await boundaryErrors('adapter-imports-relay-core.ts', 'libs/transport-relay/src/fixture.ts');
    expect(errors).toEqual([]);
  });

  it('fails when another adapter imports @core/relay-core', async () => {
    for (const lib of ['storage-gdrive', 'collab-yjs', 'crypto-web']) {
      const errors = await boundaryErrors('adapter-imports-relay-core.ts', `libs/${lib}/src/fixture.ts`);
      expect(errors, lib).toHaveLength(1);
      expect(errors[0]?.message).toContain('relay-core');
    }
  });

  it('fails when the application layer imports @core/relay-core', async () => {
    const errors = await boundaryErrors('adapter-imports-relay-core.ts', 'packages/application/src/fixture.ts');
    expect(errors).toHaveLength(1);
  });

  it('passes when apps/ imports adapters', async () => {
    const errors = await boundaryErrors('app-imports-adapters.ts', 'apps/web/app/fixture.ts');
    expect(errors).toEqual([]);
  });
});
