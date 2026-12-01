import { chooseLanguage, loadI18n, preferredLanguage, rememberedLanguage, textsWithoutCatalogs } from '@lib/i18n';
import { Button, Toaster, TooltipProvider } from '@lib/ui';
import type { i18n as I18n } from 'i18next';
import { Suspense, useEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { Outlet, useRevalidator } from 'react-router';
import { productionServices } from '../composition/production';
import { ServicesContext } from '../composition/services';
import { MessagePage } from '../features/settings/MessagePage';
import { reloadIfSiteAnswers } from '../lazy/reload';
import { useAskBeforeUnload } from '../state/before-unload';
import { useLanguageStore } from '../state/language';
import { useTheme } from '../state/theme';

let loading: Promise<I18n> | null = null;
let instance: I18n | null = null;

export async function clientLoader() {
  loading ??= loadI18n({ namespaces: ['projects', 'files', 'editor', 'compile', 'pdf', 'selftest'], document: null });
  const asked = loading;
  try {
    instance = await asked;
    const remembered = rememberedLanguage(instance);
    if (remembered !== null && remembered !== instance.language) await chooseLanguage(instance, remembered);
  } catch (error) {
    console.error(error);
    if (instance === null && loading === asked) loading = null;
  }
  useLanguageStore.getState().set(instance?.language ?? preferredLanguage());
  return null;
}

function Blank() {
  return <div className="min-h-svh bg-background" aria-busy="true" />;
}

export function HydrateFallback() {
  return <Blank />;
}

function TextsFailed() {
  const texts = textsWithoutCatalogs(preferredLanguage());
  const { revalidate, state } = useRevalidator();
  const retry = async (): Promise<void> => {
    await revalidate();
    if (!instance) await reloadIfSiteAnswers();
  };
  return (
    <MessagePage message={texts.textsFailed}>
      <Button onClick={() => void retry()} disabled={state === 'loading'}>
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
  useAskBeforeUnload(() => instance !== null && productionServices(instance.language).app.lastRunsInFlight() > 0);
  if (!instance) return <TextsFailed />;
  return (
    <I18nextProvider i18n={instance}>
      <ServicesContext.Provider value={productionServices(instance.language)}>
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
