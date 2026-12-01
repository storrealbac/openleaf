/**
 * Reloads the page when the site answers. For what failed to download a second time: after a deploy, files of the version
 * this page came from are gone for good, and the new version's page has its own. Without an answer nothing happens: a
 * reload would put the browser's error page in the place of what is open. Edits are stored as the page goes
 * (routes/project.tsx).
 */
export async function reloadIfSiteAnswers(): Promise<void> {
  if (!navigator.onLine) return;
  try {
    await fetch('/', { method: 'HEAD', cache: 'no-store' });
  } catch {
    return;
  }
  window.location.reload();
}
