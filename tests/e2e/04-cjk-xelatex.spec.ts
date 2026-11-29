// e2e 4: a CJK document on XeLaTeX: the PDF text contains 你好世界.
import { test } from '@playwright/test';
import { createProject, expectOutcome, expectPdfText, replaceText } from './helpers';

const CJK = String.raw`\documentclass{article}
\usepackage{xeCJK}
\setCJKmainfont{FandolSong-Regular.otf}
\begin{document}
你好世界
\end{document}
`;

test('a CJK document compiles on XeLaTeX', async ({ page }) => {
  await createProject(page, 'CJK test');
  await page.getByRole('combobox', { name: 'Engine' }).click();
  await page.getByRole('option', { name: 'XeLaTeX' }).click();
  await replaceText(page, CJK);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, '你好世界');
});
