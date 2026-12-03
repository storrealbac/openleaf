import { describe, expect, it } from 'vitest';
import { ruleErrors } from './lint-fixture.mjs';

const RULE = 'openleaf/boundaries';
const SRC = 'packages/application/src';

async function errorsAt(fixture, path) {
  return ruleErrors(RULE, fixture, `${SRC}/${path}`);
}

describe('slice boundaries in the application package', { timeout: 30_000 }, () => {
  it('fails when a slice imports the inside of another slice', async () => {
    for (const path of ['features/project-index/project-index.ts', 'features/project-index/project-index.test.ts']) {
      const errors = await errorsAt('slice-imports-other-slice-internal.ts', path);
      expect(errors, path).toHaveLength(1);
      expect(errors[0]?.message, path).toContain('api.ts');
    }
  });

  it('passes when a slice imports another through api.ts or a port file, or imports its own files', async () => {
    expect(await errorsAt('slice-imports-other-slice-api.ts', 'features/project-index/project-index.ts')).toEqual([]);
    expect(await errorsAt('slice-imports-other-slice-internal.ts', 'features/references/fixture.ts')).toEqual([]);
  });

  it("fails when a slice's shipped code imports another slice's testing/ folder, and passes in its tests", async () => {
    const errors = await errorsAt('slice-imports-other-slice-testing.ts', 'features/project-index/project-index.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('testing/');
    expect(
      await errorsAt('slice-imports-other-slice-testing.ts', 'features/project-index/project-index.test.ts'),
    ).toEqual([]);
  });

  it('fails when a slice or the shared kernel imports a barrel or use-cases/', async () => {
    for (const path of ['features/compile/compile-loop.ts', 'features/compile/compile-loop.test.ts', 'shared/ports/fixture.ts']) {
      const errors = await errorsAt('slice-imports-barrel.ts', path);
      expect(errors.map((e) => e.line), path).toEqual([1, 2, 3, 4, 5, 6]);
      expect(errors[0]?.message, path).toContain('cycle');
    }
  });

  it('fails when a slice imports a file of src/ports/ other than the barrel', async () => {
    const errors = await errorsAt('slice-imports-ports-folder.ts', 'features/chat/chat.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('src/ports/ holds only the public barrel');
  });

  it('passes when use-cases/ imports the barrels and a slice through api.ts or a port file', async () => {
    expect(await errorsAt('use-case-imports-slices.ts', 'use-cases/project-session.ts')).toEqual([]);
  });

  it("fails when shipped code of use-cases/ imports the inside of a slice, and passes in its tests", async () => {
    const errors = await errorsAt('use-case-imports-slice-internal.ts', 'use-cases/project-session.ts');
    expect(errors.map((e) => e.line)).toEqual([1, 2]);
    expect(errors[0]?.message).toContain('api.ts');
    expect(await errorsAt('use-case-imports-slice-internal.ts', 'use-cases/collab/collab-session.test.ts')).toEqual([]);
  });

  it('fails when shared/ imports a slice, and passes on the known type imports of project-document.ts', async () => {
    const errors = await errorsAt('shared-imports-slice-port-types.ts', 'shared/ports/project-store.ts');
    expect(errors.map((e) => e.line)).toEqual([1, 2]);
    expect(errors[0]?.message).toContain('shared/');
    expect(await errorsAt('shared-imports-slice-port-types.ts', 'shared/ports/project-document.ts')).toEqual([]);
  });

  it('passes on the one known value import of shared/, and fails on the same import anywhere else in shared/', async () => {
    expect(await errorsAt('shared-imports-spell-language.ts', 'shared/testing/memory-project-document.ts')).toEqual([]);
    for (const path of ['shared/testing/memory-remote-store.ts', 'shared/ports/project-document.ts']) {
      expect(await errorsAt('shared-imports-spell-language.ts', path), path).toHaveLength(1);
    }
  });

  it("fails when shipped code imports its own slice's testing/ folder, and passes in its tests", async () => {
    const errors = await errorsAt('slice-imports-own-testing.ts', 'features/chat/api.ts');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('testing/');
    expect(await errorsAt('slice-imports-own-testing.ts', 'features/chat/chat.ts')).toHaveLength(1);
    expect(await errorsAt('slice-imports-own-testing.ts', 'features/chat/chat.test.ts')).toEqual([]);
  });

  it('fails when shipped code of use-cases/ imports the fakes, and passes in its tests', async () => {
    const errors = await errorsAt('use-case-imports-fakes.ts', 'use-cases/project-list.ts');
    expect(errors.map((e) => e.line)).toEqual([1, 2]);
    expect(await errorsAt('use-case-imports-fakes.ts', 'use-cases/project-list.test.ts')).toEqual([]);
  });
});
