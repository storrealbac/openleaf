import { expect, test } from '@playwright/test';
import { lineWith } from './editor-aids';
import { createProject, editor, expectOutcome, expectPdfText, replaceText } from './helpers';
import { drawn, editorRoot, keyboardToToolbar, styleSelect, toolButton } from './visual';

const MAIN = String.raw`\documentclass{article}
\begin{document}
Quokkas are friendly.
\end{document}
`;

test('reach the toolbar, apply a heading level and bold, and return to the text, by keyboard', async ({ page }, testInfo) => {
  await createProject(page, 'Keyboard only');
  await replaceText(page, MAIN);
  await expectOutcome(page, 'ok');
  await expect(editor(page)).toBeFocused();

  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');

  await keyboardToToolbar(page);
  await expect(styleSelect(page)).toBeFocused();
  await expect(styleSelect(page)).toContainText('Normal text');

  await page.keyboard.press('Enter');
  const section = page.getByRole('option', { name: 'Section', exact: true });
  await expect(section).toBeVisible();
  await expect(page.getByRole('option', { name: 'Normal text', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(section).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(section).toBeHidden();
  await expect(editor(page)).toBeFocused();
  await expect(lineWith(page, 'Quokkas')).toHaveText('\\section{Quokkas are friendly.}');
  await expect(styleSelect(page)).toContainText('Section');

  await keyboardToToolbar(page);
  await expect(styleSelect(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(toolButton(page, 'Bold')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('very');
  await expect(lineWith(page, 'Quokkas')).toContainText('\\textbf{very}');
  await expect(toolButton(page, 'Bold')).toHaveAttribute('aria-pressed', 'true');
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'very');

  await editor(page).focus();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  await page.keyboard.type('Switch to visual editing');
  await expect(palette.getByRole('option', { name: 'Switch to visual editing', exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(editorRoot(page)).toHaveClass(/cm-ol-visualMode/);
  await expect(drawn(page, 'cm-ol-visual-section')).toContainText('Quokkas are friendly.');
  await expect(drawn(page, 'cm-ol-visual-bold')).toHaveText('very');
  await page.screenshot({ path: testInfo.outputPath('keyboard.png') });
});
