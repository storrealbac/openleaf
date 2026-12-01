// e2e 8: block the TeX Live tree: the status shows the network error text, not a
// LaTeX error; unblock and retry: success.
import { expect, test } from '@playwright/test';
import { createProject, expectOutcome, expectPdfText, replaceText, status } from './helpers';

// A package no blank project reads, so it must come from the tree.
const DOC = String.raw`\documentclass{article}
\usepackage{tikz}
\begin{document}
\tikz \draw (0,0) -- (1,1);
Network check.
\end{document}
`;

test('a failed TeX Live download is a network error with a working retry', async ({ page, context }, testInfo) => {
  await createProject(page, 'Network test');
  await context.route('**/texmf/**', (route) => route.abort('internetdisconnected'));
  await replaceText(page, DOC);
  await expectOutcome(page, 'network-error');
  await expect(page.locator('[data-slot="pdf-banner"]')).toHaveText(/A TeX Live file could not be downloaded\. Check your connection and try again\./);
  await expect(status(page)).not.toContainText('LaTeX error');
  await page.screenshot({ path: testInfo.outputPath('network-error.png') });

  await context.unroute('**/texmf/**');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expectOutcome(page, 'ok');
  await expectPdfText(page, 'Network check.');
});

test('an engine worker that a deploy removed: the notice says to reload the page', async ({ page, context }) => {
  await createProject(page, 'Deploy test');
  await context.route('**/assets/worker-*.js', (route) => route.fulfill({ status: 404, contentType: 'text/html', body: 'gone' }));
  await page.reload();
  await expectOutcome(page, 'network-error');
  await expect(page.locator('[data-slot="pdf-banner"]')).toContainText('A part of the app could not be downloaded.');
  await expect(page.locator('[data-slot="pdf-banner"]')).toContainText('reload the page');

  await context.unroute('**/assets/worker-*.js');
  await page.reload();
  await expectOutcome(page, 'ok');
});
