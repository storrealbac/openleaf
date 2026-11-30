// e2e 62: restoring the older of two named versions. The confirmation says a copy
// of the current state is kept; afterwards the editor and the PDF show the old
// text, the "Before restore" version is at the top of the list, and restoring
// that one brings the newer text back.
import { expect, test } from '@playwright/test';
import { createProject, editor, expectOutcome, expectPdfText, replaceText } from './helpers';
import { closeHistory, nameFromEditor, openHistory, restoreSelectedVersion, selectVersion, versionItems, versionNamed } from './history';

const OLD = String.raw`\documentclass{article}
\begin{document}
Petrels patter on the waves.
\end{document}
`;
const NEW = String.raw`\documentclass{article}
\begin{document}
Albatrosses glide for hours.
\end{document}
`;
// Edited after the last named version, so the restore records a copy of its own.
const NEWER = String.raw`\documentclass{article}
\begin{document}
Albatrosses glide for hours.
They sleep on the wing.
\end{document}
`;

test('restoring a version brings its text back, and the state before it can be restored in turn', async ({ page }, testInfo) => {
  await createProject(page, 'Restore version');
  await replaceText(page, OLD);
  await nameFromEditor(page, 'Petrels');
  await replaceText(page, NEW);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Albatrosses glide for hours.');

  await nameFromEditor(page, 'Albatrosses');
  await replaceText(page, NEWER);
  await expectPdfText(page, 'They sleep on the wing.');

  let view = await openHistory(page);
  await selectVersion(versionNamed(view, 'Petrels'));
  const result = await restoreSelectedVersion(page);
  await expect(result).toContainText('The project was restored to “Petrels”');
  await expect(result).toContainText('The state before it is the newest version');
  await expect(result).toHaveAttribute('data-skipped', '0');
  // The copy of the state before the restore is the newest version, named in words.
  const before = versionItems(view).first();
  await expect(before).toHaveAttribute('data-label', 'Before restore');
  await expect(before).toContainText('Before restore');
  await page.screenshot({ path: testInfo.outputPath('restored.png') });

  await closeHistory(page);
  await expect(editor(page)).toContainText('Petrels patter on the waves.');
  await expect(editor(page)).not.toContainText('Albatrosses');
  await expectPdfText(page, 'Petrels patter on the waves.');

  // Back: restore the copy made before the restore.
  view = await openHistory(page);
  await selectVersion(versionNamed(view, 'Before restore'));
  await restoreSelectedVersion(page);
  await closeHistory(page);
  await expect(editor(page)).toContainText('They sleep on the wing.');
  await expect(editor(page)).not.toContainText('Petrels');
  await expectPdfText(page, 'They sleep on the wing.');
});
