// e2e 151: Openleaf offers pdfLaTeX and XeLaTeX only. A project whose main file asks
// for LuaLaTeX (`% !TEX program = lualatex`, as an Overleaf export may) still imports
// and compiles: with XeLaTeX, the closest engine (both read system fonts through
// fontspec). The engine select shows XeLaTeX and offers no LuaLaTeX; the log panel
// holds one warning, on no line, saying so; the top bar counts no error. Choosing an
// engine ends the note.
import { expect, test } from '@playwright/test';
import { expectOutcome, expectPdfText, status } from './helpers';
import { writeZip } from './zip';

const MAIN = String.raw`% !TEX program = lualatex
\documentclass{article}
\usepackage{fontspec}
\begin{document}
Compiled without Lua, Zürich.
\end{document}
`;

const NOTE = 'This project asks for LuaLaTeX, which Openleaf does not offer, so it is compiled with XeLaTeX instead.';

test('an imported project that asks for LuaLaTeX compiles with XeLaTeX and says so once in the log', async ({ page }, testInfo) => {
  await page.goto('/projects');
  await page
    .getByTestId('import-zip-input')
    .setInputFiles({ name: 'lua.zip', mimeType: 'application/zip', buffer: writeZip([{ path: 'main.tex', bytes: new TextEncoder().encode(MAIN) }]) });
  await page.waitForURL(/\/p\//);
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Compiled without Lua, Zürich.');

  // The engine select shows the engine the project is compiled with, and lists no LuaLaTeX.
  const engine = page.getByRole('combobox', { name: 'Engine' });
  await expect(engine).toHaveText('XeLaTeX');
  await engine.click();
  await expect(page.getByRole('option')).toHaveText(['pdfLaTeX', 'XeLaTeX']);
  await page.keyboard.press('Escape');

  // The note: once, a warning, on no file; no error is counted.
  await expect(status(page)).toContainText('Up to date');
  await status(page).click();
  const list = page.getByRole('list', { name: 'Errors and warnings' });
  const note = list.getByRole('listitem').filter({ hasText: NOTE });
  await expect(note).toHaveCount(1);
  await expect(note).toContainText('Location unknown');
  await expect(note.getByRole('button')).toHaveCount(0);
  const log = page.locator('[data-slot="compile-log"]');
  await expect(log).toContainText('0 errors');
  await page.screenshot({ path: testInfo.outputPath('lualatex-note.png') });

  // Choosing an engine replaces the request: the next compile has no note.
  const before = Number((await status(page).getAttribute('data-compiles')) ?? '0');
  await engine.click();
  await page.getByRole('option', { name: 'pdfLaTeX' }).click();
  await expect.poll(async () => Number((await status(page).getAttribute('data-compiles')) ?? '0')).toBeGreaterThan(before);
  await expect(status(page)).toHaveAttribute('data-status', 'done');
  await expect(list.getByRole('listitem').filter({ hasText: NOTE })).toHaveCount(0);
});
