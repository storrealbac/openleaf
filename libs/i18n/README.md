# @lib/i18n

The translation layer: i18next setup, the UI languages (English, Spanish,
German, French), the catalogs for everything M1 shows, a `LanguageSwitcher`,
and helpers that turn catalogs into the text props of `@lib/editor` and
`@lib/pdf-viewer`.

**Review status.** English and Spanish are complete. **German and French are
first drafts and need review by native speakers**, ideally people who write
LaTeX in that language. The terms I was least sure of are listed under
"Open questions for reviewers" below.

## Using it in the app

```tsx
import { I18nextProvider } from 'react-i18next';
import { loadI18n, LanguageSwitcher, useT } from '@lib/i18n';

// Language: stored choice, else the browser's, else English.
// Loads `common` (plus any `namespaces` you list) before resolving; other
// namespaces load the first time a component asks for them.
const i18n = await loadI18n({ namespaces: ['projects'] });

<I18nextProvider i18n={i18n}>
  <Suspense fallback={null}>   {/* useTranslation suspends while a namespace loads */}
    <App />
  </Suspense>
</I18nextProvider>;

function Toolbar() {
  const t = useT('editor');            // keys of editor.json, typed
  return <Button>{t('recompile')}</Button>;
}
// Another namespace from the same t, also typed: t('compile:status.upToDate')
```

`useT('editor')` waits only for `editor`. A key of another namespace written
as `ns:key` is typed like the others, but its namespace must already be
loaded (list it in `loadI18n({ namespaces })`, or let a component that uses
it mount first); otherwise the key itself is shown. `test/use-t.test.tsx`
checks both forms, and that a wrong key in either form fails `tsc`.

- `loadI18n` fetches the active language's catalogs only, one chunk per
  namespace. It loads no English fallback: `bun run i18n:check` guarantees every
  language has every key. `loadI18n({ language: 'es' })` forces a language.
- `createI18n(language, { [language]: catalogs })` returns an instance from
  catalogs already in hand, ready synchronously. The app's prerendered public
  pages use it with the catalogs their build-time loader returned, so those
  catalogs travel in the page, not in the JavaScript.
- `initI18n(language)`, from the separate entry `@lib/i18n/bundled`, returns
  an instance with every catalog of every language: for tests and
  build-time code. `bundledCatalogs(language, namespaces)` (same entry) picks
  some of them, for a prerender loader. Anything that imports
  `@lib/i18n/bundled` bundles all the catalogs, so the app's browser code
  never does; `test/entry-imports.test.ts` fails if the main entry imports a
  catalog statically.
- A catalog that does not arrive is never drawn as keys: `loadI18n` rejects
  (call it again to ask again), and `chooseLanguage` rejects and leaves the
  language and the remembered choice as they were. What the app says when it
  has no catalogs is in `src/without-catalogs.ts`, in every language.
- `chooseLanguage(i18n, 'de')` switches language and remembers the choice
  (`localStorage`, key `ui-language`) once the new language's catalogs are
  here; a later choice takes the place of one still loading.
  `LanguageSwitcher` calls it, and `onFailed` when it rejects.
  `rememberLanguage(i18n, 'de')` only remembers: `LanguageSwitcher` uses it
  when given `onNavigate`, for pages whose URL carries the language.
- Both keep `<html lang>` and `<html dir>` in sync with the language, unless
  given `document: null` (the app's root writes both itself, `dir` with
  `directionOf`, as a page of another language may be shown when a change
  arrives). Use
  logical CSS properties (`ms-*`, `ps-*`, `start-*`) so right-to-left
  languages can be added later.
- Keys are typed from the English catalogs (`CustomTypeOptions`), so a typo
  in a key fails `tsc`.

### Text for the editor and the PDF viewer

Neither library imports this package; the app passes the text in.

```tsx
import { useCodemirrorPhrases, usePdfViewerLabels, useT } from '@lib/i18n';

const t = useT('editor');
const phrases = useCodemirrorPhrases();  // stable until the language changes
const labels = usePdfViewerLabels();     // same shape as PdfViewerLabels

<LatexEditor ariaLabel={t('source.labelWithFile', { path })} phrases={phrases} ... />
<PdfViewer labels={labels} ... />
```

Outside React: `codemirrorPhrases(i18n.getFixedT(null, 'editor'))` and
`pdfViewerLabels(i18n.getFixedT(null, 'pdf'))`.

`codemirrorPhrases` returns `{ [English phrase]: translation }`, ready for
`EditorState.phrases.of(...)`. CodeMirror looks translations up by its English
string, so `test/codemirror.test.ts` scans the installed `@codemirror/search`,
`lint`, `autocomplete`, `language`, `view` and `commands` packages and fails if
any phrase they use is missing from `codemirrorPhraseKeys`. After upgrading
CodeMirror, run the tests (and bump the matching devDependencies here).

### Formatting

Inside catalog strings:

| Format | Example | Output (de) |
|---|---|---|
| `{{count, number}}` | `{{count, number}} Dateien` | `1.234 Dateien` |
| `{{size, bytes}}` | `{{loaded, bytes}}` | `12,3 MB` |
| `{{duration, duration}}` (ms) | `In {{duration, duration}} kompiliert` | `In 1,2 Sek. kompiliert` |

In code: `formatBytes`, `formatDuration`, and `formatRelativeTime(then, now,
language)` for `projects:list.editedAt` ("Edited 5 minutes ago", "Editado
ayer").

## Catalogs

`locales/<language>/<namespace>.json`. One namespace per area:

| Namespace | What it covers |
|---|---|
| `common` | Product name, generic actions (cancel, delete …), language and theme controls, navigation, engine and tool names, storage errors, footer |
| `projects` | Project list: new, import zip (button and drop target, import report with skipped files), rename, delete with confirmation, empty state, last edited, size |
| `files` | File tree: new file and folder, rename, delete with confirmation, upload, name validation, image and binary preview |
| `editor` | Editor shell: back to projects, panes, the editing area's accessible name (`source.*`), engine, main file, auto-compile, recompile, stop compiling, download PDF, export zip, command palette, and CodeMirror's own phrases (`codemirror.*`) |
| `compile` | Every `CompileState`: idle, engine download with progress, compiling pass N, stopped, up to date, LaTeX errors with a count, no main file, network error with retry; the log panel and severities |
| `pdf` | PDF viewer labels: `toolbar`, `zoomIn`, `zoomOut`, `fitWidth`, `empty`, `pageStatus` |
| `selftest` | `/selftest`: check names, results (pass, fail, not configured, skipped), summary, copy results |
| `landing` | `/` |
| `privacy` | `/privacy` |

How `CompileState` maps to keys:

| State | Key |
|---|---|
| `idle` | `compile:status.idle` |
| `loading-engine` | `compile:status.loadingEngine` (`loaded`, `total`), or `loadingEngineUnknownTotal` when `totalBytes` is null; `loadingEngineHint` below it while no PDF is shown |
| `compiling` | `compile:status.compiling` (`pass`); the button `editor:stopCompile` |
| `stopped` | `compile:status.stopped` |
| `done`, `ok` | `compile:status.upToDate`; `compile:status.details` (`duration`, `count` = passes) |
| `done`, `latex-error` | `compile:status.latexError` (`count` = error diagnostics), or `latexErrorUnknown` when there are none; `stalePdf` when an older PDF is shown |
| `done`, `no-main-file` | `compile:status.noMainFile` |
| `done`, `network-error` | `compile:status.networkError` and the button `compile:status.retry` |

### Rules (enforced by `bun run i18n:check`)

- Every language has exactly the keys `en` has.
- Plurals use i18next's suffixes, and each language has exactly the forms
  `Intl.PluralRules` gives it: `_one`/`_other` in English and German,
  `_one`/`_many`/`_other` in Spanish and French (`many` is for counts like
  1,000,000: "1.000.000 de archivos"). Never build plurals or sentences by
  concatenation.
- A translation uses the same variables as English (`{{name}}`, `$t(...)`,
  and CodeMirror's `$`). A plural form may leave out `{{count}}`.
- The product name is written only in `common:appName`, which is a working
  name. Everywhere else use `$t(common:appName)`.
- A value identical to English fails, whatever its length, unless its key is
  listed in `locales/same-as-english.json` (`"*"` for every language, or per
  language). That covers engine names, "PDF", "WebAssembly", and words that
  happen to be the same, like German "Name". This is stricter than the plan's
  "more than three words" rule, on purpose: short untranslated labels are the
  most common miss.
- No empty values, only strings.

Adding a key: add it to the English file, then to `es`, `de` and `fr` in the
same commit, and run `bun run i18n:check`. Adding a namespace: add the JSON file
in every language, list it in `src/resources.ts` (`namespaces` and
`Resources`) and import it in `src/bundled.ts`.

## Style and terminology

Translate meaning, not words. Address the reader as *tú* (Spanish), *Sie*
(German) and *vous* (French). Spanish is neutral: no regional words
(*equipo*, not *ordenador* or *computadora*). French uses a no-break space
before `:` and a narrow no-break space before `?` `!` `;` and inside « ».
CodeMirror's panel keeps its own lowercase style.

One term per concept:

| English | Spanish | German | French |
|---|---|---|---|
| compile (verb / noun) | compilar / compilación | kompilieren / Kompilieren, Kompiliervorgang | compiler / compilation |
| recompile | volver a compilar | neu kompilieren | recompiler |
| stop compiling | detener la compilación | Kompilieren anhalten | arrêter la compilation |
| auto-compile | compilación automática | automatisch kompilieren | compilation automatique |
| pass | pasada | Durchlauf | passe |
| engine | motor | Engine | moteur |
| main file | archivo principal | Hauptdatei | fichier principal |
| log | registro | Protokoll | journal |
| error / warning / info | error / advertencia / información | Fehler / Warnung / Hinweis | erreur / avertissement / information |
| source | código fuente | Quelltext | source |
| file / folder | archivo / carpeta | Datei / Ordner | fichier / dossier |
| upload (files) | subir | hochladen | ajouter |
| download | descargar | herunterladen | télécharger |
| import / export | importar / exportar | importieren / exportieren | importer / exporter |
| zip | zip | ZIP-Datei | zip |
| delete | eliminar | löschen | supprimer |
| rename | cambiar nombre | umbenennen | renommer |
| theme | tema | Farbschema | thème |
| self-test / check | prueba del navegador / comprobación | Browser-Selbsttest / Test | autotest / test |
| command palette | paleta de comandos | Befehlspalette | palette de commandes |
| sign-in | inicio de sesión | Anmeldung | connexion |
| file server | servidor de archivos | Dateiserver | serveur de fichiers |

## Open questions for reviewers

German:
- **Engine** for the TeX engine. Common in German TeX writing, but Overleaf's
  German UI says *Compiler*.
- **Protokoll** for the log (and *Vollständiges Protokoll* for the raw log).
  Many users just say *Log*.
- **Meldungen** for CodeMirror's "Diagnostics" panel.
- **Farbschema** for theme (alternative: *Design*).
- **Hinweis** for the `info` severity.
- **Durchlauf** for a compile pass.
- **los** for CodeMirror's "go" button in "Go to line".
- **Relay für die Zusammenarbeit** (self-test check name).

French:
- **journal** for the log. Many French LaTeX users say *log* or *fichier log*.
- **Ajouter des fichiers** for uploading files. *Importer* is taken by zip
  import, and *téléverser* reads as Canadian to some.
- **passe** for a compile pass.
- **Autotest du navigateur** for the self-test page.
- **occurrence** for a search match in CodeMirror.
- **Relais de collaboration** (self-test check name).
- **mesure d'audience** for analytics on the privacy page.

Spanish (reviewed by me, but worth a second look): **registro** for the log,
**pasada** for a pass, **Sugerencias** for CodeMirror's completions,
**Relé de colaboración**.

## Tests

`cd libs/i18n && bun run test` (Node): the checker on generated fixtures,
language detection, the setup (bundled and lazy), plural forms, formatters,
CodeMirror phrase coverage, PDF labels, and a server render of the switcher.
