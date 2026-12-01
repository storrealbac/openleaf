// Lints a fixture as if it lived at the given place in the repository, with the repository's
// real ESLint config, and returns the messages of one rule.
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const eslint = new ESLint({ cwd: root });

/**
 * @param {string} ruleId
 * @param {string} fixture file name under test/fixtures/
 * @param {string} pretendPath repo-relative path the fixture is linted at
 */
export async function ruleErrors(ruleId, fixture, pretendPath) {
  const code = await readFile(join(here, 'fixtures', fixture), 'utf8');
  const [result] = await eslint.lintText(code, { filePath: join(root, pretendPath) });
  if (!result) throw new Error('ESLint returned no result');
  const fatal = result.messages.filter((m) => m.fatal);
  if (fatal.length > 0) throw new Error(fatal.map((m) => m.message).join('\n'));
  return result.messages.filter((m) => m.ruleId === ruleId);
}
