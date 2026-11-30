import { useLoaderData, type MetaArgs } from 'react-router';
import { publicCatalogsOf, publicI18n } from '../features/public/i18n';
import { licenseEntries, missingNotices, type LicenseEntry } from '../features/spelling/licenses';
import { LicensesPage } from '../features/spelling/LicensesPage';

/**
 * Runs at build time only (the page is prerendered, react-router.config.ts): the notice
 * texts, read from their files by features/spelling/licenses.ts, reach the browser in the
 * page's HTML and its data file, not in the JavaScript bundle.
 */
export function loader(): { entries: LicenseEntry[]; missing: readonly string[] } {
  return { entries: licenseEntries(), missing: missingNotices };
}

export function meta({ matches }: MetaArgs) {
  const data = publicCatalogsOf(matches);
  if (!data) return [];
  const t = publicI18n(data).getFixedT(null, 'privacy');
  return [{ title: t('licenses.meta.title') }, { name: 'description', content: t('licenses.meta.description') }];
}

export default function Licenses() {
  const { entries, missing } = useLoaderData<typeof loader>();
  return <LicensesPage entries={entries} missing={missing} />;
}
