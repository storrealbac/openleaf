import { loadI18n, preferredLanguage, textsWithoutCatalogs } from '@lib/i18n';
import { Button, Toaster, TooltipProvider } from '@lib/ui';
import type { i18n as I18n } from 'i18next';
import { Suspense, useEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Outlet, useRevalidator } from 'react-router';
import { productionServices } from '../composition/production';
import { ServicesContext } from '../composition/services';
import { MessagePage } from '../features/settings/MessagePage';
import { useAskBeforeUnload } from '../state/before-unload';
import { useLanguageStore } from '../state/language';
import { useTheme } from '../state/theme';

let loading: Promise<I18n> | null = null;
let instance: I18n | null = null;

/**
 * The editor's pages load their catalogs before rendering; nothing here is prerendered. Catalogs that do not arrive
 * are asked for again by the next navigation, or by the person (TextsFailed).
 */
export async function clientLoader() {
  if (!instance) useLanguageStore.getState().set(preferredLanguage()); // <html lang>, also when the catalogs do not arrive
  loading ??= loadI18n({ namespaces: ['projects', 'files', 'editor', 'compile', 'pdf', 'selftest'] });
  const asked = loading;
  try {
    instance = await asked;
  } catch (error) {
    console.error(error);
    if (loading === asked) loading = null;
  }
  return null;
}

/** Shown while the catalogs load (no text: there is no language yet). */
function Blank() {
  return <div className="min-h-svh bg-background" aria-busy="true" />;
}

export function HydrateFallback() {
  return <Blank />;
}

/** The catalogs did not arrive: said in the person's language, without them. */
function TextsFailed() {
  const texts = textsWithoutCatalogs(preferredLanguage());
  const { revalidate, state } = useRevalidator();
  return (
    <MessagePage message={texts.textsFailed}>
      <Button onClick={() => void revalidate()} disabled={state === 'loading'}>
        {texts.retry}
      </Button>
    </MessagePage>
  );
}

export default function AppLayout() {
  const theme = useTheme();
  const setLanguage = useLanguageStore((s) => s.set);
  useEffect(() => {
    if (!instance) return;
    const i18n = instance;
    setLanguage(i18n.language);
    const sync = (lng: string) => setLanguage(lng);
    i18n.on('languageChanged', sync);
    return () => i18n.off('languageChanged', sync);
  }, [setLanguage]);
  // On every page of the app: a project that was left is still being uploaded.
  useAskBeforeUnload(() => instance !== null && productionServices().app.lastRunsInFlight() > 0);
  if (!instance) return <TextsFailed />;
  return (
    <I18nextProvider i18n={instance}>
      <ServicesContext.Provider value={productionServices()}>
        <TooltipProvider>
          <Suspense fallback={<Blank />}>
            <Outlet />
          </Suspense>
          <Toaster theme={theme} position="bottom-center" />
        </TooltipProvider>
      </ServicesContext.Provider>
    </I18nextProvider>
  );
}
