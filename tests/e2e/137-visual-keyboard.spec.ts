// e2e 137: with the keyboard only. From the text, Escape then Shift+Tab reaches the formatting
// toolbar (one tab stop, on its text style select); the select applies "Section" to the line and
// gives the focus back to the text; the toolbar again, Right to Bold, Enter: bold at the cursor,
// and typing goes on inside it. The command palette switches to visual editing, where the
// heading and the bold word are drawn.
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

  // The cursor on the third line.
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');

  // To the toolbar: its one tab stop is the text style select.
  await keyboardToToolbar(page);
  await expect(styleSelect(page)).toBeFocused();
  await expect(styleSelect(page)).toContainText('Normal text');

  // Open it, one down to "Section", Enter: the line is a section; the text has the focus.
  await page.keyboard.press('Enter');
  const section = page.getByRole('option', { name: 'Section', exact: true });
  await expect(section).toBeVisible();
  // The list opens with the current style highlighted; only then does one Down reach "Section"
  // (a key pressed before that highlights the first item instead).
  await expect(page.getByRole('option', { name: 'Normal text', exact: true })).toHaveAttribute('data-highlighted', '');
  await page.keyboard.press('ArrowDown');
  await expect(section).toHaveAttribute('data-highlighted', '');
  await page.keyboard.press('Enter');
  await expect(section).toBeHidden();
  await expect(editor(page)).toBeFocused();
  await expect(lineWith(page, 'Quokkas')).toHaveText('\\section{Quokkas are friendly.}');
  await expect(styleSelect(page)).toContainText('Section');

  // To the toolbar again (it remembers the select), Right to Bold, Enter: bold at the cursor; typing goes in it.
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

  // The cursor away from the heading (the download took the focus): a construct the cursor touches shows its source.
  await editor(page).focus();
  await page.keyboard.press('ControlOrMeta+End');
  // The command palette, by keyboard: visual editing.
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
