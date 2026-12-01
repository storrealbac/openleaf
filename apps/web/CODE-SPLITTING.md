# Code splitting in apps/web

What each page downloads before it is usable, what waits until it is opened, and how to keep
it that way. Written for M5 Task 4 (docs/superpowers/plans/2026-11-30-m5-speed.md) without a
build: every statement below comes from the static import graph of the sources, not from a
chunk report. The size check (`node libs/testing/bin/bundle-size.mjs`, in the static layer of
`bun run selftest`) gives the real figures from the next build; `--files` lists the files of each
page.

## How the app is split

- **By route** (React Router framework mode). Each route module is an entry of the bundler, and
  a URL loads only the modules of the routes it matches, with what they import statically.
  `clientLoader` and `HydrateFallback` are split into chunks of their own, and `loader` is removed
  from the browser's bundle altogether (React Router, "Automatic Code Splitting",
  https://reactrouter.com/explanation/code-splitting). This is why `public-layout.tsx`'s loader can
  import every catalog (`@lib/i18n/bundled`) and `licenses.tsx`'s every notice text: they run at
  build time only (https://reactrouter.com/how-to/pre-rendering).
- **By part, inside a route**: `import()` in `app/lazy/`. Vite makes each dynamic import a chunk,
  rewrites it to fetch the chunk's static imports and CSS in the same round trip, and evaluates it
  only after its CSS is in (Vite, "Features: Async Chunk Loading Optimization", "CSS
  Code-Splitting", https://vite.dev/guide/features).
- **The languages** were already split: the app's pages fetch one catalog per language and
  namespace on demand (`libs/i18n/src/lazy.ts`, one chunk per `locales/<lang>/<ns>.json`), and the
  public pages carry their own language's catalogs in their HTML and `.data` file. No user downloads
  four languages. Nothing was changed in `libs/i18n`.
- **No `manualChunks`.** Chunks are grouped by the bundler alone, so a module exists once, in one
  chunk: no second copy of `@codemirror/state`, of a zustand store, or of the i18n instance can
  appear. The one bundler setting added is in `vite.config.ts`: the history's merge view
  (`libs/editor/src/DiffView.tsx`, `diff-view/`) is marked side-effect free, so `@lib/editor`'s
  index, which re-exports it beside `LatexEditor`, does not pull it into the editor's chunk. It
  splits and copies nothing. **To check on the first build**: if `@codemirror/merge` (look for
  `cm-mergeView`) is still in the project route's chunks, the clean fix is in `libs/editor`: a
  subpath export (`@lib/editor/diff-view`) or `"sideEffects"` in its package.json.

## Before (the import graph on m4-parity)

Sizes are of the TypeScript sources reached (not bundled, not compressed): they rank the parts;
they are not what the browser downloads.

| Page | Route modules | What it reached statically |
|---|---|---|
| Landing, privacy, licences (×4 languages) | root, public-layout, the page | React, React Router, `@lib/ui` (Base UI), `@lib/i18n` (i18next), the theme and language stores, **and through `Brand` in `AppHeader.tsx` → `AccountControl` → `drive/hooks.ts`: `@core/application` (344 KB of source) and `@core/domain` (325 KB)**. No editor, PDF, engine, Yjs or spell check code. |
| Projects | root, app-layout, projects | All of the composition root (`composition/production.ts`): `@core/application` with its fakes (566 KB), `@core/domain`, `@lib/collab-yjs` with Yjs (141 KB), `@lib/storage-gdrive` (91 KB), `@lib/storage-local`, `@lib/refs-zotero`, `@lib/crypto-web`, `@lib/transport-relay`, `@lib/compiler-busytex` (the adapter only: the engine is a worker), `@lib/archive-zip` (fflate); the projects screen (91 KB), the template gallery, the personal sync setting. |
| Join, open-with, self-test | root, app-layout, the page | The same composition root, and the join screen (10 KB) or the self-test. |
| Editor (`/p/:id`) | root, app-layout, project | The above, and everything of the workspace at once: `@lib/editor` (426 KB) with CodeMirror 6, `codemirror-lang-latex`, the Vim and Emacs packages and `@codemirror/merge`; `@lib/pdf-viewer` with PDF.js (`pdf.min.mjs` alone is 136 KB gzip; its worker 378 KB gzip, fetched when a PDF is opened); the history (46 KB), review (56 KB), chat (45 KB), references (61 KB), editor aids with the symbol catalogue (53 KB), the share dialog, word count, command palette, the visual toolbar. |

Already loaded on demand before this task: the engine and its worker (on the first compile),
the spell check (`composition/spelling.ts` → `spell-engine.ts`, Hunspell and its dictionaries),
MathJax (`composition/math-engine.ts`), the language catalogs, Google's scripts.

Not knowable without a build: the bytes per chunk, how the bundler groups shared modules into
common chunks, whether tree shaking drops the unused exports of the barrels (`@lib/ui`,
`@core/application`, `@lib/editor`, `@lib/collab-yjs`) or keeps modules for their top-level
calls, and the chunk names.

## After

| Page | Loads before it is usable |
|---|---|
| Landing, privacy, licences | root, public-layout, the page: React, React Router, `@lib/ui`, `@lib/i18n`, the two small stores. `Brand` moved to `features/settings/Brand.tsx` (re-exported from `AppHeader.tsx`), so the public header no longer reaches the account control or the core. Checked with a script that walks the static imports from `root.tsx`, `public-layout.tsx` and each page: no module of `@core/*`, `composition/`, `@lib/editor`, `@lib/pdf-viewer`, `@lib/collab-yjs`, `@lib/compiler-busytex`, `@lib/storage-*`, `@lib/spell-hunspell` or `@lib/math` is reached (the loaders' imports aside, which run at build time only). No lazy component is rendered on these pages: their prerendered HTML is what it was, in all four languages. |
| Projects | As before, without the template gallery. The personal sync setting stays: it is shown on the page at once (under the tags). |
| Join, open-with | As before. The join screen itself needs no editor; it needs the composition root (Google sign-in and Drive to fetch the shared file), and the composition root brings Yjs and fflate: see "Not done". |
| Editor, no PDF | The workspace without the parts below. |
| Editor with a PDF | The above, then `pdf-viewer.client` (PDF.js) and PDF.js's worker. |

Once a project is open, the editor also fetches the code of the projects page (`lazy/route-ahead.ts`), so
that its way back works offline. React Router's own prefetch is not used for it: it reloads the window when
its download fails.

### Every lazy boundary

All in `app/lazy/` (the machinery in `feature.tsx`). Each wrapper has the name and props of the
component it stands for, so the workspace renders it exactly where and how it did; the features
still export their components, so the wrappers import them by name.

| Part (chunk named after) | Wrapper | Loads when | Preloaded on | Wait state | Failure |
|---|---|---|---|---|---|
| PDF viewer, PDF.js (`pdf-viewer.client`) | `lazy/pdf-viewer.tsx` `PdfViewer`, used by `features/workspace/PdfPane.tsx` | there is a PDF to show | a compile running (`state.status === 'compiling'`) | a stand-in drawn like the viewer without a document (toolbar, disabled controls, the "no PDF" text); with a PDF waiting, the pages area stays blank as the viewer leaves it while loading, and "Loading…" is announced in the viewer's live region | in the pages area, with Try again |
| History and merge view (`HistoryView`) | `lazy/workspace.tsx` `HistoryView` | History opened | pointer over or focus on History | `fill`: the history's place, a note in its middle | in its place, Try again and Close |
| Review panel (`ReviewPanel`) | `ReviewPanel` | the panel opened (button, palette, a mark clicked, a comment started) | pointer/focus on Review | `fill`, inside the panel already in its place | Try again, Close |
| Chat (`ChatPane`) | `ChatPane` | the chat opened | — (ChatButton is the chat feature's own component) | `fill` | Try again, Close |
| Share dialog (`ShareDialog`) | `ShareDialog` | Share | pointer/focus on Share | `overlay` | Try again, Close |
| Word count (`WordCountDialog`) | `WordCountDialog` | More → Word count, palette | pointer/focus on More | `overlay` | Try again, Close |
| Editor settings with spell check language, My words and the personal sync setting (`ProjectEditorSettings`) | `ProjectEditorSettings` | the settings opened from the editor's bar, More, or the palette | pointer/focus on the bar's settings button, on More | `overlay` | Try again, Close |
| New file from Zotero (`NewFromZoteroDialog`) | `NewFromZoteroDialog` | the file tree's "New file from Zotero" | — (the control is in the file tree) | `overlay` | Try again, Close |
| Command palette (`CommandPalette`) | `CommandPalette` | Ctrl/Cmd+K, Ctrl/Cmd+Shift+P, More → Command palette | pointer/focus on More | `overlay` | Try again, Close |
| Symbol palette and its catalogue (`SymbolPalette`) | `SymbolPalette` (in `EditorPane.tsx`) | the Σ button, the palette | pointer/focus on Σ | `quiet`: announced only (it opens below the editor) | a line with Try again, Close |
| Formatting toolbar (`FormatToolbar`) | `FormatToolbar` (in `EditorPane.tsx`) | an editable LaTeX file is shown (it is shown in both modes) | — | a box of the toolbar's height, border and background: nothing below moves | in that box, Try again |
| "Insert figure" and "Insert table" dialogs (`InsertFigureDialog`, `InsertTableDialog`), one chunk each | `InsertFigureDialog`, `InsertTableDialog` (in `EditorPane.tsx`) | the dialog is opened from the toolbar, its menu or the command palette | — | the overlay note | in the overlay, with "Try again" and "Close" |
| Template gallery (`TemplateGallery`) | `lazy/projects.tsx` `TemplateGallery`, in `ProjectsScreen.tsx` | "New from template" | — | `overlay` | Try again, Close |
| Project dialogs (`MoreProjectDialogs`: rename, copy, remove, what an import reports; "New project" stays in the page) | `lazy/projects.tsx`, in `ProjectsScreen.tsx` | a project's menu, the selection bar, an import | Right after the page is drawn, so they are there offline too | `overlay` | Try again, Close |
| Tag dialogs (`TagDialogs`: new, rename or recolour, delete) | `lazy/projects.tsx` `TagDialog`, `DeleteTagDialog`, in `ProjectsScreen.tsx` | "New tag", a tag's menu | Right after the page is drawn, so they are there offline too | `overlay` | Try again, Close |

Wait states: `overlay` puts a small "Loading…" note in the middle of the window after 400 ms
(nothing for a short wait), over the page, without a backdrop and without taking the focus; it is
a `role="status"` region, so it is announced at once. The focus stays on the control that opened
the part; the dialog mounts already open and takes the focus as it always did (Base UI focuses
it on mount, `initialFocus` included) and gives it back on close. `fill` shows the same note in
the middle of the pane. Failure: `role="alert"`, the app's "Something went wrong" text, Try again
(which fetches again), and Close where the part can be closed; asking for the part again also
retries. The wait and failure elements carry `data-lazy="<part>"` and
`data-lazy-state="loading|failed"`.

Why not `React.lazy` and `Suspense`: a rejected `lazy()` keeps its rejection, so a part whose
download failed once could not be retried without a reload
(https://react.dev/reference/react/lazy); and a component that suspends without its own boundary
reaches the app layout's `<Suspense>`, which would blank the whole page. A retry calls `import()`
again; browsers do not keep a failed module fetch in their module map under the current HTML
standard, but this was not tried on this machine.

`retrySpelling` (the editor's "Try again" under a failed dictionary) is two calls; it is kept in
`lazy/workspace.tsx` as well, so that the button does not have to fetch the settings dialog.
`useFollowDraft` moved from `review/ReviewPanel.tsx` (which still re-exports it) to
`review/follow-draft.ts`, so that the workspace can follow a draft comment without the panel.

### What stays in the editor's first load, and why

- **Vim and Emacs.** `@lib/editor`'s `key-bindings.ts` imports `@replit/codemirror-vim` and
  `@replit/codemirror-emacs` statically and picks one by the `keyBindings` string. The app cannot
  load them on demand without changing the library. What it would need: either a subpath entry
  (`@lib/editor/key-bindings`) exporting `keyBindingsExtension`, and a `keyBindings` prop that also
  takes a ready extension (`{ mode, extension }`), so the app imports the entry with `import()`
  when Vim or Emacs is chosen; or a prop `loadKeyBindings(mode) => Promise<Extension>` that the
  editor calls and reconfigures a compartment with when it resolves. Either way the default mode
  stays synchronous.
- **The spell check settings code reached from the editor**: `spelling/SpellingNote.tsx` imports
  `percentOf` from `spelling/SpellingSettings.tsx`, which brings the settings panel and
  `PersonalSyncSetting` into the editor's chunk. Moving `percentOf` to `spelling/language.ts`
  would split them off; not done (another task is writing in `features/spelling/`).
- **The Zotero account dialog**: `references/LinkedFileBar.tsx` renders it, and the bar is shown
  with any linked file. A boundary would go inside the references feature.
- **The composition root on every app page**: `createApp` takes its ports synchronously, and the
  project document, chat and archive ports have synchronous methods, so Yjs and fflate cannot be
  fetched on first use from the app alone. Async factories for those ports would let the projects
  and join pages skip them.

## How to add a feature without growing the first load

1. Keep the feature's component exported from its own file, as usual (the wrapper imports it).
2. If it is not shown when the page opens, add a part and a wrapper in `app/lazy/` (or the
   page's file there):
   ```tsx
   export const fooPart = feature('foo', () => import('../features/foo/FooDialog'));
   export function FooDialog(props: ComponentProps<typeof FooDialogComponent>) {
     return (
       <Lazy part={fooPart} wanted={props.open} wait="overlay" onClose={() => props.onOpenChange(false)}>
         {(m) => <m.FooDialog {...props} />}
       </Lazy>
     );
   }
   ```
   `import type` the component for its props; a value import would put it back in the chunk.
3. Render the wrapper where the component was rendered; import it from `app/lazy/`.
4. Add `onPointerEnter={fooPart.preload}` and `onFocus={fooPart.preload}` to the control that
   opens it, when that control is in hand.
5. Make sure nothing else that loads at once imports the feature's module for a value (a hook, a
   constant): move that value to a small module of its own, and re-export it from the old place.
   The graph script used for this document (a walk of static `import`/`export ... from`) or the
   size check's `--files` shows what a page reaches.
6. Never add a `manualChunks` rule that could put one library's modules in two chunks.
7. Run the size check after a build; if a page grows past its budget
   (`libs/testing/bundle-budgets.json`), the check fails and `--files` says what came in.

## The checks

- `libs/testing/bin/bundle-size.mjs` (static layer): gzip -9 of the JavaScript and CSS each page
  needs: the landing page from `build/client/index.html`; the projects page and the editor from
  React Router's browser manifest (`assets/manifest-*.js`: entry, root, app layout, route, and
  their static imports); the editor with a PDF adds the `pdf-viewer.client-*` chunk and
  `pdf.worker*`. Budgets: landing 200 KB and editor with a PDF 1.2 MB (the plan); projects 450 KB
  and editor without a PDF 700 KB (guesses, to correct from the first run). With no build it
  passes and says so. It fails if the PDF viewer chunk is gone (no longer split).
- `tests/e2e/150-landing-loads-no-editor.spec.ts`: the landing page requests none of the app's
  chunks (by name: route and lazy chunks are named after their modules, which is stable as long
  as the files keep their names; shared chunks are named by the bundler and are not relied on)
  and no code holding CodeMirror, the merge view, PDF.js, Yjs, the engine adapter, Hunspell or
  MathJax (by a string each library's code holds); opening a project does request the editor,
  PDF.js, Yjs and the engine adapter, and not the history.

## Measured on the first build (2026-11-30)

`node libs/testing/bin/bundle-size.mjs` on a build, compressed with gzip -9 (JavaScript and CSS a page needs before it is usable):

| Page | Compressed | Raw | Files | The plan's target |
|---|---|---|---|---|
| Landing | 235.6 KB | 775.2 KB | 24 | 200 KB (missed by 36 KB) |
| Projects | 503.4 KB | 1,621.2 KB | 37 | none |
| Editor, no PDF | 768.6 KB | 2,432.4 KB | 48 | none |
| Editor with a PDF | 1,272.0 KB | 4,076.3 KB | 50 | 1.2 MB (missed by 72 KB) |

- Before the component kit was marked side-effect free in `vite.config.ts`, the landing page was 292.4 KB: it carried the whole kit, with the command palette's and the toasts' libraries.
- What the landing page's 235.6 KB is: React and the router (109 KB in two files), the translation library with the header's language menu and its popup code (77 KB), the style sheet (16 KB), the theme menu (12 KB), and small files. Loading the two header menus when first opened would bring it under 200 KB.
- Checked in the editor's first load: no file holds the diff view, PDF.js, the spell checker or MathJax; Yjs is in exactly one file. The Vim and Emacs packages are still there (see above).
- The check's budgets (`libs/testing/bundle-budgets.json`) are these figures plus a few percent, so a change that grows a page fails the self-test's static layer.
