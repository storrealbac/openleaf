// What the app says when the catalogs themselves did not arrive. In the code, in every language: these few texts cannot
// be fetched, and they must not bring a catalog into the main entry (test/entry-imports.test.ts).
import type { Language } from './languages';

export interface TextsWithoutCatalogs {
  /** The app's texts did not arrive. */
  textsFailed: string;
  retry: string;
}

const TEXTS: Readonly<Record<Language, TextsWithoutCatalogs>> = {
  en: {
    textsFailed: 'The app’s texts could not be downloaded. Check your connection and try again.',
    retry: 'Try again',
  },
  es: {
    textsFailed: 'No se pudieron descargar los textos de la aplicación. Revisa tu conexión y vuelve a intentarlo.',
    retry: 'Reintentar',
  },
  de: {
    textsFailed: 'Die Texte der App konnten nicht heruntergeladen werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
    retry: 'Erneut versuchen',
  },
  fr: {
    textsFailed: 'Les textes de l’application n’ont pas pu être téléchargés. Vérifiez votre connexion et réessayez.',
    retry: 'Réessayer',
  },
};

export function textsWithoutCatalogs(language: Language): TextsWithoutCatalogs {
  return TEXTS[language];
}
