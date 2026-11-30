// e2e 131: in visual mode a heading, bold text and a list look as such (larger and bold, bold,
// markers instead of \item); putting the cursor in the bold word by a click shows `\textbf{` and
// `}`; leaving it hides them again. The PDF is the same in both modes.
import { expect, test } from '@playwright/test';
import { expectCompiledAfter, finishedCompiles } from './compile-tools';
import { lineWith } from './editor-aids';
import { createProject, downloadPdf, expectOutcome, pdfText, replaceText } from './helpers';
import { chooseMode, drawn } from './visual';

const MAIN = String.raw`\documentclass{article}
\begin{document}
\section{Results}
Quokkas are \textbf{small} and friendly.
\begin{itemize}
  \item Islands
  \item Leaves
\end{itemize}
\end{document}
`;

const px = (value: string) => Number.parseFloat(value);

test('headings, bold and lists are drawn; the cursor shows the source; the PDF is the same', async ({ page }, testInfo) => {
  await createProject(page, 'Looks');
  // The new project's own first compile is over before the text is replaced: the PDF read
  // below is then the one made from this text, not the first one.
  await expectOutcome(page, 'ok');
  const first = await finishedCompiles(page);
  await replaceText(page, MAIN);
  await expectCompiledAfter(page, first);
  await expectOutcome(page, 'ok');
  const inCode = pdfText(await downloadPdf(page));
  expect(inCode).toContain('Results');

  await chooseMode(page, 'Visual');
  // The heading: its title only, larger than the text and bold.
  const heading = drawn(page, 'cm-ol-visual-section');
  await expect(heading).toHaveText('Results');
  const sizes = await heading.evaluate((el) => {
    const content = el.closest('.cm-content');
    return { heading: getComputedStyle(el).fontSize, text: content ? getComputedStyle(content).fontSize : '0', weight: getComputedStyle(el).fontWeight };
  });
  expect(px(sizes.heading)).toBeGreaterThan(px(sizes.text));
  expect(Number(sizes.weight)).toBeGreaterThanOrEqual(700);
  await expect(lineWith(page, 'Results')).toHaveText('Results');

  // Bold: the word drawn bold, the command hidden.
  const bold = drawn(page, 'cm-ol-visual-bold');
  await expect(bold).toHaveText('small');
  expect(Number(await bold.evaluate((el) => getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(700);
  await expect(lineWith(page, 'Quokkas are')).toHaveText('Quokkas are small and friendly.');

  // The list: two markers, no \item, no \begin{itemize} line text.
  await expect(drawn(page, 'cm-ol-visual-itemMarker')).toHaveCount(2);
  await expect(page.locator('[data-editor-path]:not([hidden]) .cm-content')).not.toContainText('\\item');
  await page.screenshot({ path: testInfo.outputPath('visual.png') });

  // The cursor in the bold word: its source shows; elsewhere, hidden again.
  await bold.click();
  await expect(lineWith(page, 'Quokkas are')).toHaveText('Quokkas are \\textbf{small} and friendly.');
  await page.keyboard.press('ControlOrMeta+End');
  await expect(lineWith(page, 'Quokkas are')).toHaveText('Quokkas are small and friendly.');

  // The PDF, compiled again in visual mode, has the same text.
  const before = await finishedCompiles(page);
  await page.getByRole('banner', { name: 'Project toolbar' }).getByRole('button', { name: 'Recompile', exact: true }).click();
  await expectCompiledAfter(page, before);
  await expectOutcome(page, 'ok');
  expect(pdfText(await downloadPdf(page))).toBe(inCode);
});
