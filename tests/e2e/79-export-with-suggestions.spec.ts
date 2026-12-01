// e2e 79: the exported zip holds the text as it is: with the pending insertion,
// without the pending deletion, and no review data (no comment, no record of a
// suggestion) anywhere in it.
import { expect, test } from '@playwright/test';
import { exportFiles } from './actions';
import { cursorAtEndOf } from './collab';
import { createProject, documentText, expectOutcome, replaceText } from './helpers';
import { changes, commentOn, selectPhrase, turnTrackingOn } from './review';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Petrels feed at sea.

Puffins nest in burrows on the high cliffs.
\end{document}
`;
const COMMENT = 'Secret review note about petrels';
const INSERTED = ' Storm petrels patter on the water.';
const REMOVED = ' on the high cliffs';

test('the exported zip has pending insertions, lacks pending deletions, and holds no review data', async ({ page }) => {
  await createProject(page, 'Export review');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');

  await commentOn(page, 'Petrels feed', COMMENT);
  await turnTrackingOn(page);
  await cursorAtEndOf(page, 'Petrels feed at sea.');
  await page.keyboard.type(INSERTED);
  await selectPhrase(page, REMOVED);
  await page.keyboard.press('Backspace');

  const panel = page.getByRole('region', { name: 'Review', exact: true });
  await expect(changes(panel, 'insert')).toHaveCount(1);
  await expect(changes(panel, 'delete')).toHaveCount(1);
  await expect.poll(() => documentText(page)).toContain('Puffins nest in burrows.');

  const files = await exportFiles(page);
  const main = files.get('main.tex')?.toString('utf8') ?? '';
  expect(main).toContain(`Petrels feed at sea.${INSERTED}`);
  expect(main).toContain('Puffins nest in burrows.');
  expect(main).not.toContain('high cliffs');
  // No review data: no project internals, and neither the comment nor any author's name in any file.
  expect([...files.keys()].filter((path) => path.startsWith('.project') || /review|comment/i.test(path))).toEqual([]);
  for (const [path, bytes] of files) {
    const text = bytes.toString('latin1');
    expect(text, path).not.toContain(COMMENT);
    expect(text, path).not.toContain('Anonymous');
  }
});
