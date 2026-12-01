// What the app says when the catalogs themselves did not arrive, or nothing else can be drawn. In the code, in every
// language: these few texts cannot be fetched, and they must not bring a catalog into the main entry (test/entry-imports.test.ts).
import type { Language } from './languages';

export interface TextsWithoutCatalogs {
  /** The app's texts did not arrive. */
  textsFailed: string;
  retry: string;
  /** A page could not be shown, whatever the reason. */
  pageFailed: string;
  reload: string;
  projects: string;
}

const TEXTS: Readonly<Record<Language, TextsWithoutCatalogs>> = {
  en: {
    textsFailed: 'The app’s texts could not be downloaded. Check your connection and try again.',
    retry: 'Try again',
    pageFailed: 'Something went wrong, and this page cannot be shown. Reload it; if you are offline, once you are connected again.',
    reload: 'Reload',
    projects: 'Projects',
  },
  es: {
    textsFailed: 'No se pudieron descargar los textos de la aplicación. Revisa tu conexión y vuelve a intentarlo.',
    retry: 'Reintentar',
    pageFailed: 'Algo salió mal y esta página no se puede mostrar. Recárgala; si no tienes conexión, cuando vuelvas a tenerla.',
    reload: 'Recargar',
    projects: 'Proyectos',
  },
  de: {
    textsFailed: 'Die Texte der App konnten nicht heruntergeladen werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
    retry: 'Erneut versuchen',
    pageFailed: 'Etwas ist schiefgegangen, und diese Seite kann nicht angezeigt werden. Laden Sie sie neu; wenn Sie offline sind, sobald Sie wieder verbunden sind.',
    reload: 'Neu laden',
    projects: 'Projekte',
  },
  fr: {
    textsFailed: 'Les textes de l’application n’ont pas pu être téléchargés. Vérifiez votre connexion et réessayez.',
    retry: 'Réessayer',
    pageFailed: 'Une erreur s’est produite et cette page ne peut pas être affichée. Rechargez-la ; si vous êtes hors ligne, une fois la connexion rétablie.',
    reload: 'Recharger',
    projects: 'Projets',
  },
};

export function textsWithoutCatalogs(language: Language): TextsWithoutCatalogs {
  return TEXTS[language];
}
