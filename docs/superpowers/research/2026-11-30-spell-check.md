# Spell check in a browser-only LaTeX editor: approach and dictionaries

Research date: 2026-11-30. Every page and file cited below was read on that date. npm facts come from `npm view` (registry metadata only). GitHub facts come from the GitHub API or the file listing of a repository, read with `gh api`; no package was installed and no repository was cloned. Each claim is marked **[primary]** (read in the project's own source, docs, spec or license), **[secondary]** (a third party's write-up or issue), or **[inference]** (my own reasoning).

## Summary and recommendation

**Overleaf now spell-checks in the browser with Hunspell compiled to WebAssembly.** Overleaf's open-source front end runs Hunspell in a Web Worker. It loads `.aff` and `.dic` files as static assets from its own `@overleaf/dictionaries` package, which holds Debian's Hunspell dictionaries converted to UTF-8. The commit "Use Hunspell for client-side spellchecking" is dated 2024-10-02, and the separate spelling service was removed on 2024-11-12. So the belief in the question is correct. Overleaf checks only the "Normal" text nodes of its LaTeX syntax tree, and only on the visible lines that changed. It keeps a 15,000-entry cache of checked words. The language is set per project. Learned words are stored per user on Overleaf's server. Overleaf's repository is AGPL-3.0, the same license as this project, so its worker and extension code can be reused with attribution.

**The browser's built-in spell check is not enough on its own.** CodeMirror 6 turns it off by default (`spellcheck: "false"`). It can be turned back on through `EditorView.contentAttributes`. When on, it underlines LaTeX command names and labels. The page cannot read its results, cannot add words, and cannot force a language. It does not work on iOS Safari, which, as CodeMirror's author explains, does not check content that scripts have changed. Firefox for Android has no spell checker at all.

**Plain-JavaScript Hunspell readers fail on German.** `nspell` (last published 2022) and `typo-js` (2.0.0, 2026-11-16) both lack the `COMPOUNDBEGIN`/`COMPOUNDMIDDLE`/`COMPOUNDEND` rules that the German dictionary relies on. One project measured `nspell` with `dictionary-de` rejecting 6 of 12 ordinary German words, `Lebenslauf` among them.

**Recommendation.**

1. **Approach.** Use Hunspell 1.7.x compiled to WebAssembly with Emscripten and run it in a module Web Worker. Follow Overleaf's `compile.sh` and `hunspell.worker.ts`, or reuse them, since they are AGPL-3.0. Show misspellings as CodeMirror `Decoration.mark` ranges. Check only the visible lines that changed, about one second after the last edit, and cache results per word and language. Ask for suggestions only when the user opens the context menu. Do not use an npm WASM wrapper: `hunspell-wasm` (0.3.0, 2024-10-31) has 5 stars and reads files through Node's `fs`, and `hunspell-asm` was last published in 2022. Building the module from Hunspell's own source is a 15-line script.
2. **Dictionaries, one per language, served as static files and fetched only when that language is chosen:**
   - **en-US**: SCOWL/ESDB `hunspell-en_US-2026.02.25` from `en-wl/wordlist`. Fallback: `dictionary-en` 4.0.0, which is SCOWL 2020.12.07.
   - **en-GB**: SCOWL/ESDB `hunspell-en_GB-ise-2026.02.25` from the same release. Offer `-ize` (Oxford spelling) as a variant later if users ask.
   - **es**: `rla-es` v2.9 (2025-01-02), using the generic `es` dictionary, which covers all regional variants. Fallback: `dictionary-es` 4.0.0, which is rla-es 2.8.
   - **de**: `dictionary-de` 3.0.0 (igerman98). It is the smallest German option. Overleaf's `de_DE` (Debian frami, 4.4 MB `.dic`) has more words and is the alternative if coverage complaints come in.
   - **fr**: Grammalecte "Classique" via `dictionary-fr` 3.0.0 (version 7.5), or the newer 7.7 that distributions now package.
3. **Cost in bytes.** The Hunspell `.wasm` is about 0.8–0.9 MB raw and is downloaded once for all languages. Overleaf's file is 884,805 bytes but was built with `-g2`, so a release build should be smaller [inference]. The bytes downloaded for each language, raw, with the compressed size shown where a source gives one:

   | Language | Raw `.aff` + `.dic` | Compressed (source) |
   |---|---|---|
   | en-US | ≈ 0.55 MB | ≈ 187 KB zip of the 2026 release (primary); ≈ 200 KB npm tarball of `dictionary-en` (secondary) |
   | en-GB | ≈ 0.55 MB | ≈ 187 KB zip (primary) |
   | es | 0.87 MB | ≈ 232 KB `dictionary-es` tarball (secondary); 307 KB `es.xpi` of rla-es 2.9 (primary) |
   | de | 1.14 MB | ≈ 336 KB `dictionary-de` tarball (secondary) |
   | fr | 1.43 MB | ≈ 300 KB, reported in 2020 for `dictionary-fr` (secondary) |

   A static host that serves gzip or Brotli should land near the compressed column [inference]. Set long cache lifetimes, since dictionary files change only on upgrade.
4. **Licensing.** All five dictionaries may be served from the site of an AGPL-3.0 project. Ship each dictionary's license and notice file next to its `.aff`/`.dic`, and list them on an "About / Licenses" page. German needs the most care. It is "GPL version 2 or 3": take GPL-3, keep the copyright notice and a copy of the GPL, and link the upstream igerman98 source (see "Not settled").
5. **Language, learned words, fallback.** Store the spell-check language as a project setting shared with collaborators. Overleaf does it per project, and TeXstudio reads a `% !TeX spellcheck = de_DE` magic comment, which could seed that setting. Store learned words per user in IndexedDB. A shared project word list is optional. Keep misspelling marks out of the Yjs document, because each client computes its own. **Fallback if the choice fails:** if WebAssembly or a dictionary fails to load, let the user switch on the browser's own spell check (`spellcheck="true"` plus `lang` on the content element). It costs nothing to download, but it marks LaTeX syntax and gives no "add word". If Hunspell WASM itself proves unworkable, the next engine to try is `typo-js` 2.x for en, es and fr only, with German left to the browser.

---

## 1. Approaches

### 1.1 The browser's own spell check on CodeMirror 6

- **Off by default.** CodeMirror sets `spellcheck: "false"`, `autocorrect: "off"`, `autocapitalize: "off"` and `writingsuggestions: "false"` on `.cm-content` ([editorview.ts, codemirror/view](https://github.com/codemirror/view/blob/main/src/editorview.ts), around line 525) **[primary]**. The documented way to turn it on is `EditorView.contentAttributes.of({spellcheck: "true"})`. A forum answer says exactly this ([discuss: Set spellcheck attribute](https://discuss.codemirror.net/t/set-spellcheck-attribute-with-highlighter/3861)) **[secondary]**.
- **Chromium and Firefox desktop.** CodeMirror's author, September 2026: "My Chromium 52 (Linux) spell-checks content inside CodeMirror as expected." The original reporter then found the failure only under Electron 44, not in Chrome 152. A second user reports the same failure on plain Chrome 152 with a more complex setup, and that report has no answer ([discuss thread 9886](https://discuss.codemirror.net/t/native-spellcheck-is-never-applied-to-a-codemirror-6-editing-host-on-chromium-152-electron-44/9886)) **[primary for the author's statement, secondary for the reports]**. I found no Firefox-specific report.
- **Safari.** CodeMirror's author, 2022: Safari does not spell-check "when the editable DOM is changed programmatically", which CodeMirror does for syntax highlighting. On a workaround: "I'm not aware of any other solutions." The attribute works in Chrome and Safari on macOS, but not on iOS ([discuss thread 4128](https://discuss.codemirror.net/t/os-level-spellcheck-is-disabled-on-ios-even-after-adding-contentattribute/4128)) **[primary]**. In a WKWebView, WebKit checks only when "Check Spelling While Typing" is on, and that setting is off by default per app ([cowriting-editor #12](https://github.com/dozwa/cowriting-editor/issues/12)) **[secondary]**. This does not apply to Safari itself.
- **Firefox for Android has no spell checker.** Bug "Use Android's system spell checker in GV" has been open (NEW) since 2019-04-04 ([Bugzilla 1541697](https://bugzilla.mozilla.org/show_bug.cgi?id=1541697)) **[primary]**.
- **What it cannot do.**
  - The attribute "is merely a hint for the browser: browsers are not required to check for spelling errors." The content "may be sent to a third party for spellchecking results" ([MDN spellcheck](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/spellcheck)) **[primary]**.
  - No web API exposes the browser's results, adds words to its dictionary, or picks its dictionary. The page can only set `lang`, and the browser may ignore it **[inference; MDN describes no such API]**.
  - It checks every word in the editable element, so `\usepackage`, `\label{fig:foo}` and citation keys get underlined. Lines can be excluded by setting `spellcheck="false"` on them with decorations. Monkatraz, the author of a CodeMirror spell checker, notes that the DOM-level approach "will spellcheck everything - including markup" ([discuss thread 3254](https://discuss.codemirror.net/t/showing-off-spellchecking-in-cm6-without-tricks/3254)) **[secondary]**.
  - The marks are drawn by the browser, so they cannot be exposed through the editor's own accessibility path, such as a diagnostics list **[inference]**.
- **What CodeMirror's author recommends instead.** In 2021 he suggested extracting text from the syntax tree: "I think it shouldn't be hard to iterate over the tree and 'mask out' all the markup tokens" ([discuss thread 3254](https://discuss.codemirror.net/t/showing-off-spellchecking-in-cm6-without-tricks/3254)) **[primary]**. Overleaf does exactly this (section 1.5).

### 1.2 Hunspell compiled to WebAssembly

| Package | Version, last publish | License | Unpacked size | Notes |
|---|---|---|---|---|
| `hunspell-wasm` (rotemdan) | 0.3.0, 2024-10-31 | `(LGPL-2.0 OR GPL-2.0 OR MPL-1.1)` | 1.05 MB (`hunspell.wasm` 811,567 B) | 5 stars. `createHunspellFromFiles` imports `fs/promises`, so it is Node-only. `createHunspellFromStrings` may work in a browser but this is untested ([repo](https://github.com/rotemdan/hunspell-wasm), [src/Hunspell.ts](https://github.com/rotemdan/hunspell-wasm/blob/main/src/Hunspell.ts)) **[primary; browser use is inference]** |
| `nuspell-wasm` (rotemdan) | 0.1.1, 2024-11-12 | LGPL-3.0 | 1.25 MB | 0 stars ([repo](https://github.com/rotemdan/nuspell-wasm)) **[primary]** |
| `hunspell-asm` (kwonoj) | 4.0.2, last modified 2022-06-18 | MIT (wrapper) | 4.9 MB | Inactive. Overleaf's worker cites its wrapper as a reference **[primary, npm]** |
| Overleaf's own build (not on npm) | in repo, active 2026 | AGPL-3.0 repo; Hunspell tri-license inside | `hunspell.wasm` 884,805 B + `hunspell.mjs` 123,102 B | Built with `-s ENVIRONMENT=worker -s ALLOW_MEMORY_GROWTH -O2 -g2` from a pinned Hunspell commit ([compile.sh](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hunspell/compile.sh), [wasm dir](https://github.com/overleaf/overleaf/tree/main/services/web/frontend/js/features/source-editor/hunspell/wasm)) **[primary]** |

- **Hunspell itself** is at v1.7.6 (2026-10-26) and was last pushed to on 2026-11-21 ([hunspell/hunspell](https://github.com/hunspell/hunspell)). Its license header reads "Version: MPL 1.1/GPL 2.0/LGPL 2.1 … Alternatively, the contents of this file may be used under the terms of either the GNU General Public License Version 2 or later … or the GNU Lesser General Public License Version 2.1 or later" ([license.hunspell](https://github.com/hunspell/hunspell/blob/master/license.hunspell)) **[primary]**. "GPL 2 or later" lets an AGPL-3.0 project use it under GPL-3.0 **[inference]**.
- **Worker and loading.** Overleaf's worker fetches `${lang}.dic` and `${lang}.aff` as `ArrayBuffer`s and writes them into Emscripten's MEMFS. It calls `Hunspell_create`, then adds a second `.dic` that holds the learned words through `Hunspell_add_dic` ([hunspell.worker.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hunspell/hunspell.worker.ts)) **[primary]**.
- Full Hunspell handles German compounding, because the `.aff` rules are Hunspell's own **[inference: it is the reference implementation the dictionaries are written for]**.

### 1.3 Hunspell readers in plain JavaScript

| Package | Version, last publish | License | Unpacked size |
|---|---|---|---|
| `nspell` | 2.1.5, last modified 2022-06-22. Repo last pushed 2021-01-17 | MIT | 42 KB |
| `typo-js` | 2.0.0, published 2026-11-16 (1.4.0 on 2026-10-14) | BSD-3-Clause ("Modified BSD") | 733 KB (ships dictionaries) |
| `hunspell-spellchecker` | 1.0.2, last modified 2022-06-18 | "Apache 2" | — |

Sources: `npm view`; [nspell repo](https://github.com/wooorm/nspell); [Typo.js repo](https://github.com/cfinke/Typo.js) **[primary]**.

- **nspell and German.** The README's affix-support list leaves `COMPOUNDFLAG`, `COMPOUNDBEGIN`, `COMPOUNDLAST`, `COMPOUNDMIDDLE`, `COMPOUNDPERMITFLAG` and `CHECKCOMPOUND*` unchecked ([nspell readme](https://github.com/wooorm/nspell#affix-options)) **[primary]**. The German `.aff` of `dictionary-de` uses `COMPOUNDBEGIN x`, `COMPOUNDMIDDLE y`, `COMPOUNDEND z`, `COMPOUNDPERMITFLAG c`, `ONLYINCOMPOUND o`, `NEEDAFFIX h` and `CIRCUMFIX f` ([de/index.aff](https://github.com/wooorm/dictionaries/blob/main/dictionaries/de/index.aff), lines 540–577) **[primary]**. One project measured `nspell` 2.1.5 with `dictionary-de` rejecting 6 of 12 ordinary German words (`finden`, `gehen`, `Lebenslauf`, `Muttersprache`, `Berufserfahrung`, `Vorschau`), and 190 of 421 words in its German text ([cv-giovanni #246](https://github.com/PigLardLord/cv-giovanni/issues/246), 2026-09-20) **[secondary]**. Open nspell issues on German: [#25 "nspell.add fails to add word to german dictionary"](https://github.com/wooorm/nspell/issues/25) and [#47 "lowercase infinitive not working in german"](https://github.com/wooorm/nspell/issues/47) **[primary]**.
- **nspell memory and load time.** Figures from a contributor's 2020 performance work, on `dictionary-fr` in Node 14:
  - Building the dictionary took about 3.3 s: "~800ms to run the regexes, ~800ms to check for the existence of the potential new words …, ~1.5s to add new keys".
  - Peak memory "went from ~600MB to ~250MB" after the fix ([nspell PR #35](https://github.com/wooorm/nspell/pull/35), [PR #32](https://github.com/wooorm/nspell/pull/32), [issue #31](https://github.com/wooorm/nspell/issues/31)) **[primary, contributor's measurements]**.
  - nspell expands affixed forms up front. Italian and Portuguese "hang", and one user reports `dictionary-pt-br` reaching "1,4GB of RAM" ([nspell #11](https://github.com/wooorm/nspell/issues/11)) **[secondary]**.
- **typo-js 2.0.0.** It is newly rewritten, and its README claims "affixed forms are never generated up front, so memory use stays proportional to the size of the dictionary file". Its supported-flag list includes `COMPOUNDRULE`, `COMPOUNDMIN`, `ONLYINCOMPOUND` and `NEEDAFFIX`, but not `COMPOUNDBEGIN`/`MIDDLE`/`END` or `COMPOUNDPERMITFLAG` ([Typo.js README](https://github.com/cfinke/Typo.js#readme)) **[primary]**. So German compounds are likely unsupported **[inference]**. Open issues include [#56 "High CPU and memory usage with long misspelled words"](https://github.com/cfinke/Typo.js/issues/56) (2017) **[primary]**. I found no measured figures for 2.0.0.

### 1.4 Newer options

- **`spellbook`** (Rust, helix-editor). Crate 0.4.2 (2026-06-03), MPL-2.0, "alpha". It is a Rust rewrite of Nuspell. "Some dictionaries which use complex compounding directives may work less well" ([README](https://github.com/helix-editor/spellbook)) **[primary]**. There is no npm or WASM package, so it would need its own wasm-bindgen build **[inference]**. Measurements, native, en_US ([compare.md](https://github.com/helix-editor/spellbook/blob/master/docs/compare.md)) **[primary]**:
  - `check` of "earth": 197 ns in Hunspell, 126 ns in Nuspell, 43 ns in Spellbook.
  - Peak heap for en_US: Hunspell 3.2 MB, Nuspell 4.2 MB, Spellbook 2.2 MB.
  - pt_BR "takes a hefty 100ms to initialize" in Spellbook.
- **`nuspell-wasm`**: see 1.2.
- **`spellchecker-wasm`** 0.4.0 (2026-10-18, MIT, 19 MB unpacked). It is SymSpell in Rust and uses frequency word lists for de, fr, es and others, not Hunspell affix rules ([repo](https://github.com/justinwilaby/spellchecker-wasm)) **[primary]**. With no morphology, it would flag valid inflected or compound forms that are missing from its 100,000-entry lists **[inference]**.
- **`harper.js`** 3.2.0 (2026-11-13, Apache-2.0, 96 MB unpacked) is an English grammar checker **[primary, npm]**. It handles English only, so it is out of scope.
- **ZSpell** expands all affixes. It has no compound support, and for pt_BR it ran over six minutes and used over 100 GB before being killed ([spellbook compare.md](https://github.com/helix-editor/spellbook/blob/master/docs/compare.md)) **[primary, Spellbook author's test]**.

### 1.5 What Overleaf does today

- **Client-side Hunspell WASM, confirmed.**
  - Commit "Use Hunspell for client-side spellchecking (#20286)", 2024-10-02 (the first commit of `hunspell.worker.ts`).
  - "Remove the spelling service (#21554)", 2024-11-12.
  - The current `services/` folder has no `spelling` service ([services/](https://github.com/overleaf/overleaf/tree/main/services)).
  - All **[primary]**, from the commit history of [overleaf/overleaf](https://github.com/overleaf/overleaf). The repository license is AGPL-3.0.
- **Library.** Hunspell is built with Emscripten in Docker from a pinned upstream commit, as shown in 1.2 ([build.sh](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hunspell/build.sh), [compile.sh](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hunspell/compile.sh)). It runs in a module worker created by `HunspellManager`, which uses message ids and an `AbortController` per check ([HunspellManager.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hunspell/HunspellManager.ts)) **[primary]**.
- **Dictionaries.** `services/web/package.json` depends on `@overleaf/dictionaries` from `github.com/overleaf/dictionaries` tag v0.0.3. Webpack copies its `dictionaries/` folder to `js/dictionaries/<version>/` ([webpack.config.js](https://github.com/overleaf/overleaf/blob/main/services/web/webpack.config.js), [ExpressLocals.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/infrastructure/ExpressLocals.mjs)). That repository says: "Hunspell dictionaries, converted to UTF-8 from Debian packages. … Each dictionary is licensed under the terms specified in the `hunspell-*` or `myspell-*` Debian package from which it was derived" ([overleaf/dictionaries](https://github.com/overleaf/dictionaries)). It was last pushed 2024-10-15 and contains about 70 languages **[primary]**. File sizes are in section 2.
- **Extra words.**
  - For `en_US`, a bundled list of technical terms (`Abaqus`, `AdaBoost`, `ANOVA`…) is loaded as an extra dictionary ([wordlists/](https://github.com/overleaf/overleaf/tree/main/services/web/frontend/js/features/source-editor/hunspell/wordlists)).
  - A global ignore list contains `LaTeX`, `BibTeX`, `XeLaTeX`, `http` and similar ([ignored-words.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/dictionary/ignored-words.ts)) **[primary]**.
- **What is skipped.** Only syntax nodes named `Normal` are checked. The walk stops at any node whose `noSpellCheckProp` matches its context ([tree-operations/text.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/utils/tree-operations/text.ts)). The list, from [latex-language.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/languages/latex/latex-language.ts) **[primary]**:
  - in any parent: `BibKeyArgument`, `BibliographyArgument`, `BibliographyStyleArgument`, `DocumentClassArgument`, `LabelArgument`, `PackageArgument` and `RefArgument`;
  - `OptionalArgument` of `\documentclass`, `\includegraphics`, `\\` (`LineBreak`), `\usepackage`, and of `\begin{figure}` and list environments;
  - `ShortTextArgument` of `\date` and `\setlength`;
  - `TextArgument` of `\begin{tabular}`.

  The grammar also shows the following **[primary: grammar; inference: what follows for spelling]**:
  - **Comments** are a separate `Comment` token (`@skip { Comment }`), so they are never checked.
  - **Math** (`Math` rule) contains no `Normal` tokens, so it is skipped, apart from `\text{}`-style `MathTextCommand`, whose `TextArgument` is checked.
  - **Verbatim** environments produce `VerbatimContent`, not `Normal`, so they are skipped.
  - **Command names** are `CtrlSeq` tokens, so they are skipped.

  Grammar source: [latex.grammar](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/lezer-latex/latex.grammar). Words are split with `Intl.Segmenter` (word granularity) when it supports the locale, and otherwise with `/\\?['\p{L}]+/gu` ([spellchecker.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/spellchecker.ts), [helpers.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/helpers.ts)) **[primary]**.
- **Where the language is chosen.**
  - Per project: `spellCheckLanguage: { type: String, default: 'en' }` in the Project model.
  - A user default under the same name in the User model ([Project.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/models/Project.mjs) line 48, [User.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/models/User.mjs) line 101) **[primary]**.
  - Overleaf's help says the language is chosen in the project's settings menu ([Overleaf help: change spell check language](https://cn.sharelatex.com/learn/how-to/Change_spell_check_language)) **[secondary page of the same vendor]**.
- **Where learned words are kept.**
  - Per user, in MongoDB collection `spellingPreferences` (`$addToSet: { learnedWords: word }`), with a size cap `Settings.maxDictionarySize` ([LearnedWordsManager.mjs](https://github.com/overleaf/overleaf/blob/main/services/web/app/src/Features/Spelling/LearnedWordsManager.mjs)).
  - They reach the page as the meta tag `ol-learnedWords` ([learned-words.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/learned-words.ts)) **[primary]**.
  - They are not per project and not in the document **[primary, from the model]**.

## 2. Dictionaries

### 2.1 Candidates and sizes

| Lang | Upstream (latest) | npm package (wooorm) | License as stated upstream | Raw `.aff` / `.dic` (wooorm) | Overleaf's file (Debian) |
|---|---|---|---|---|---|
| en-US | SCOWL / ESDB, [en-wl/wordlist](https://github.com/en-wl/wordlist) release `rel-2026.02.25`. `hunspell-en_US-2026.02.25.zip` is 187,271 B | `dictionary-en` 4.0.0 (2023-11-03), SCOWL 2020.12.07, npm `(MIT AND BSD)` | Kevin Atkinson's permissive notice plus Geoff Kuenning's BSD-style affix notice (quoted below) | 3,086 / 551,762 B | `en_US` 3,131 / 860,381 B |
| en-GB | Same release: `hunspell-en_GB-ise` 187,291 B and `-ize` 187,298 B (zip) | `dictionary-en-gb` 3.0.0 (2023-11-03), SCOWL en_GB-ise, npm `(MIT AND BSD)` | Same as en-US | 3,086 / 552,106 B | `en_GB` 35,308 / 1,226,507 B (LibreOffice en_GB; see "Not settled") |
| es | [sbosio/rla-es](https://github.com/sbosio/rla-es) v2.9, 2025-01-02. `es.xpi` 306,823 B, `es.oxt` 1,475,270 B | `dictionary-es` 4.0.0 (2023-11-03), rla-es 2.8 `es_ES`, npm `(GPL-3.0 OR LGPL-3.0 OR MPL-1.1)` | GPL-3.0+ or LGPL-3.0+ or MPL-1.1+, the user's choice | 167,135 / 706,202 B | `es_ES` 167,135 / 703,244 B |
| de | igerman98, [j3e.de](https://www.j3e.de/ispell/igerman98/index_en.html). The page gives no version; wooorm's license says © 1999–2016 | `dictionary-de` 3.0.0 (2023-11-03), npm `(GPL-2.0 OR GPL-3.0)` | GPL version 2 or 3. Upstream also offers an OASIS license for unmodified copies | 19,199 / 1,118,194 B | `de_DE` (frami) 19,297 / 4,419,933 B |
| fr | Grammalecte "Dictionnaires orthographiques français". Wooorm ships 7.5; distributions now ship 7.7 ([Arch hunspell-fr-revised 7.7](https://archlinux.org/packages/extra/any/hunspell-fr-revised/)) | `dictionary-fr` 3.0.0 (2023-11-03), npm `MPL-2.0` | MPL-2.0 | 199,870 / 1,229,133 B | `fr` (classical) 292,269 / 2,592,051 B |

Sources:
- wooorm file sizes: the GitHub contents listings of [wooorm/dictionaries](https://github.com/wooorm/dictionaries/tree/main/dictionaries), which was last pushed 2024-09-09.
- Overleaf file sizes: the listing of [overleaf/dictionaries/dictionaries](https://github.com/overleaf/dictionaries/tree/main/dictionaries).
- npm versions and licenses: `npm view`.
- Release asset sizes: the GitHub releases of `en-wl/wordlist` and `sbosio/rla-es`.

All **[primary]**.

Compressed sizes from secondary sources: `dictionary-en` 200 KB packed, `dictionary-de` 336 KB, `dictionary-es` 232 KB, `dictionary-pt` 1.4 MB ([ep_spellcheck #150](https://github.com/ether/ep_spellcheck/issues/150)). "The raw french dictionary actually compresses down to ~300kb" ([nspell #31](https://github.com/wooorm/nspell/issues/31), 2020). Both are **[secondary]**.

### 2.2 License texts that decide it

- **English (SCOWL/ESDB).** "Permission to use, copy, modify, distribute, and sell any part of the English Speller Database (ESDB …), or word lists created from it, is hereby granted without fee, provided that the above copyright notice appears in all copies and that both the above copyright notice and this notice appear in supporting documentation." Two more conditions apply:
  - "If you are using a spell checker dictionary created from ESDB than that uses an affix file than the copyright notice after '== Affix file' applies." That notice is Geoff Kuenning's BSD-style text: "Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation…".
  - The AU and UKACD notices apply only to Australian English or to lists larger than size 80. en_US and en_GB at the normal size are not affected.

  Source: [Copyright](https://github.com/en-wl/wordlist/blob/master/Copyright) **[primary]**. **Allowed. Show:** Atkinson's notice, Kuenning's affix notice, and the COCA paragraph ("as long as this notice is preserved").
- **Spanish (rla-es).** "El proyecto y los diccionarios se distribuyen bajo un triple esquema de licencias disjuntas: GNU GPL versión 3 o posterior, GNU LGPL versión 3 o posterior o MPL versión 1.1 o posterior. Puede seleccionar libremente bajo cuál de estas licencias realizará el uso." ([LICENSE.md](https://github.com/sbosio/rla-es/blob/master/LICENSE.md)) **[primary]**. **Allowed.** Take GPL-3.0-or-later or LGPL-3.0-or-later. **Show:** the copyright line (Santiago Bosio and contributors) and the chosen license text.
- **German (igerman98).** "This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License version 2 or 3 as published by the Free Software Foundation." ([wooorm de/license](https://github.com/wooorm/dictionaries/blob/main/dictionaries/de/license)) **[primary]**. Debian's copyright file adds the OASIS alternative: "Without any modifications this dictionary may be distributed with programs that …", and "Any modifications of the dictionary files are not allowed for this agreement, modifications require the use of the GNU GENERAL PUBLIC LICENSE." ([Debian hunspell-de-de copyright](https://metadata.ftp-master.debian.org/changelogs/main/i/igerman98/stable_hunspell-de-de.copyright)) **[primary]**. This is "GPL-2 **or** GPL-3", not GPL-2.0-only. Under GPL-3 it is compatible with AGPL-3.0 by GPL-3 §13: "you have permission to link or combine any covered work with a work licensed under version 3 of the GNU Affero General Public License into a single combined work" ([GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.txt)) **[primary]**. Served as a separate file, it is more likely an "aggregate" (GPL-3 §5: "Inclusion of a covered work in an aggregate does not cause this License to apply to the other parts of the aggregate") **[primary text, inference in applying it]**. **Allowed.** Under GPL-3 §4: "keep intact all notices … and give all recipients a copy of this License along with the Program". **Show:** Björn Jacke's copyright, a copy of the GPL-3, and where to get the source.
- **French (Grammalecte).** "Licence : MPL : Mozilla Public License version 2.0" ([wooorm fr/license](https://github.com/wooorm/dictionaries/blob/main/dictionaries/fr/license)). Debian: "Copyright: 2007-2018 Dicollecte contributors … License: MPL-2.0" ([overleaf/dictionaries hunspell-fr-classical.copyright.txt](https://github.com/overleaf/dictionaries/blob/main/dictionaries/hunspell-fr-classical.copyright.txt)) **[primary]**. MPL-2.0 §3.1: "You must inform recipients that the Source Code Form of the Covered Software is governed by the terms of this License, and how they can obtain a copy of this License." ([MPL-2.0](https://www.mozilla.org/media/MPL/2.0/index.txt)) **[primary]**. **Allowed.** **Show:** the MPL-2.0 notice and a link to the license. If the files are changed, the changed files stay MPL-2.0.
- **Hunspell engine.** MPL-1.1 or GPL-2.0+ or LGPL-2.1+, quoted in 1.2. **Allowed** under GPL-3/LGPL-3. **Show** its notice.

### 2.3 Flags

- **No candidate is non-commercial**, and **none is GPL-2.0-only**. German is "GPL-2 or GPL-3"; take GPL-3.
- **German is the strictest**, because the GPL requires offering source. Is a generated `.dic` the "preferred form for modification"? igerman98 is built from its own source lists (see "Not settled").
- **en-GB in Overleaf's set is unclear.** Overleaf's `en_GB` comes from the Debian LibreOffice package. Its copyright file lists `dictionaries/en/*` as Kevin Atkinson, "License: custom0" (the SCOWL text). But the size, 1.2 MB, differs from SCOWL's en_GB, and the copyright line does not name the en_GB word list's maintainer ([hunspell-en-gb.copyright.txt](https://github.com/overleaf/dictionaries/blob/main/dictionaries/hunspell-en-gb.copyright.txt)) **[primary; the mismatch is my inference]**. Using SCOWL's own en_GB avoids the question.
- **The Free German Dictionary** (an alternative German word list) states no license on its project page, and it has no `.aff` ([SourceForge germandict](https://sourceforge.net/p/germandict/code)) **[primary]**. Do not use it.
- **`spellchecker-wasm` frequency lists**: I did not find their licenses. They are not recommended anyway.

## 3. What to check in a LaTeX file

| Construct | Overleaf | LTeX (defaults) | TeXstudio |
|---|---|---|---|
| Command names (`\foo`) | skipped (`CtrlSeq`) | skipped ("The command name itself is ignored, but the arguments are not ignored") | skipped ("All text outside of LaTeX commands is checked") |
| `\ref`, `\eqref`, `\autoref`, `\cref` | skipped (`RefArgument`) | replaced by a dummy word | — |
| `\cite…` | skipped (`BibKeyArgument`) | dummy | — |
| `\label` | skipped | ignored | — |
| `\input`, `\include`, `\includegraphics` | path args are not `Normal` [inference]; `\includegraphics` options skipped | ignored | — |
| `\usepackage`, `\documentclass` (with options) | skipped | ignored | — |
| `\url`, `\href` | — | dummy | — |
| `\bibliography`, `\bibliographystyle` | skipped | ignored | — |
| Environment names | skipped (`EnvName` tokens) [inference from grammar] | `\begin{…}` args ignored | — |
| Math (`$…$`, `\[…\]`, `equation`…) | skipped; `\text{}` inside math is checked | replaced by dummy words | — |
| `verbatim`, `lstlisting`, `minted`, `tikzpicture` | verbatim skipped | ignored (`verbatim`, `lstlisting`, `minted`, `tikzpicture`, `textpos`, babel-language envs) | — |
| Comments `% …` | **not checked** | **not checked** (processed as markup) | not stated |
| Optional args of commands | skipped for the commands listed above only | — | "text in options of LaTeX commands is also checked" |

Sources:
- Overleaf: [latex-language.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/languages/latex/latex-language.ts) and [latex.grammar](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/lezer-latex/latex.grammar) **[primary]**.
- LTeX: [settings](https://valentjn.github.io/ltex/settings.html); [LatexAnnotatedTextBuilderDefaults.kt](https://github.com/valentjn/ltex-ls/blob/develop/src/main/kotlin/org/bsplines/ltexls/parsing/latex/LatexAnnotatedTextBuilderDefaults.kt) (lines 429–903, 915–940); comments are handled by `processPercentage()` → `addMarkup(comment, …)` in [LatexAnnotatedTextBuilder.kt](https://github.com/valentjn/ltex-ls/blob/develop/src/main/kotlin/org/bsplines/ltexls/parsing/latex/LatexAnnotatedTextBuilder.kt) **[primary]**. The original LTeX repo is archived (last pushed 2023-10-06). The maintained fork is [ltex-plus/ltex-ls-plus](https://github.com/ltex-plus/ltex-ls-plus) (pushed 2026-11-27).
- TeXstudio: [configuration](https://texstudio-org.github.io/configuration.html), which also documents the magic comment `% !TeX spellcheck = de_DE` **[primary]**.

**Take-away [inference].** Reuse the editor's Lezer LaTeX tree, as Overleaf does, and check only plain text nodes. Skip comments, math (except `\text{}`), verbatim-like environments, command names, and the key, path, package and label arguments. Also add `\url`/`\href` targets, `\eqref`/`\cref`/`\autoref`, `\bibitem` keys, and `lstlisting`/`minted`/`tikzpicture` bodies, which LTeX skips. Whether to check comments is a policy choice. Both reference tools skip them.

## 4. Cost

### 4.1 Measured figures found

- **Hunspell, native, en_US.** About 0.2–4 µs per `check`, depending on the word; peak heap about 3.2 MB (Spellbook author's Criterion and DHAT runs, [compare.md](https://github.com/helix-editor/spellbook/blob/master/docs/compare.md)) **[primary]**. Hunspell compiled to WASM will be slower by an unknown factor; I found no published figure **[inference]**.
- **Spellbook, native, pt_BR (312,000 stems).** 100 ms to initialize **[primary]**.
- **nspell, `dictionary-fr`, Node 14.** About 3.3 s to build and about 250 MB peak after the 2020 optimizations ([nspell #35](https://github.com/wooorm/nspell/pull/35)) **[primary, contributor's measurement]**.
- **Monkatraz's `spellchecker-wasm` setup (2021).** About 70 KB of WASM and about 2 MB for a 135,000-word English frequency list ([discuss 3254](https://discuss.codemirror.net/t/showing-off-spellchecking-in-cm6-without-tricks/3254)) **[secondary]**.
- No primary source gives load time, memory or words per second for Hunspell WASM with de, es or fr in a browser worker (see "Not settled").

### 4.2 How Overleaf keeps it cheap (all [primary], from [spellchecker.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/spellchecker.ts) and [cache.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/cache.ts))

- **Visible lines only.** `getWordsToCheck` takes `view.viewport` and checks only lines inside it.
- **Changed lines only.** Changes are composed into a `ChangeSet` (`trackedChanges`), and only the changed lines within the viewport are re-checked. A viewport scroll re-checks the whole viewport.
- **Debounce.** `scheduleSpellCheck` waits 1000 ms after an edit. The first check waits for the parser to reach the end of the viewport (`waitForParser`).
- **Word cache.** An LRU of 15,000 entries keyed by `lang:word` is shared by all editor instances. Only unknown words go to the worker. The cache is reset when a word is learned or unlearned.
- **Cancel stale work.** Each new check aborts the previous request with an `AbortController`.
- **Suggestions on request only.** `suggest(word)` is a separate worker message, sent from the context menu ([context-menu.tsx](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/context-menu.tsx)).
- **One worker per language.** Each worker is created when the language is chosen and destroyed when it changes ([use-hunspell.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/hooks/use-hunspell.ts)). Spell check is skipped if `supportsWebAssembly()` is false.

**With Yjs [inference].** Remote edits arrive as ordinary CodeMirror transactions through the Yjs binding, so the same changed-lines path handles them. Misspelling marks and the cache are local state and must not go into the Y.Doc.

## 5. Accessibility

- **`aria-invalid="spelling"`.** WAI-ARIA 1.2 defines the value: "spelling — A spelling error was detected". The note reads: "This state is being deprecated as a global state in ARIA 1.2. In future versions it will only be allowed on roles where it is specifically supported." Its "Used in Roles" list includes `textbox` but not generic inline elements ([WAI-ARIA 1.2, aria-invalid](https://www.w3.org/TR/wai-aria-1.2/#aria-invalid)) **[primary]**. MDN describes `aria-invalid` only for form controls and adds no guidance for marking a single word inside one ([MDN aria-invalid](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-invalid)) **[primary]**.
  - CodeMirror's content element has `role="textbox"` ([editorview.ts](https://github.com/codemirror/view/blob/main/src/editorview.ts)) **[primary]**. Putting `aria-invalid="spelling"` on the whole textbox would only say "this field has a spelling error somewhere" **[inference]**.
  - Putting it on a `<span>` inside is outside ARIA 1.2's allowed roles, and it is unknown whether screen readers announce it there (see "Not settled").
- **Diagnostics.** `@codemirror/lint` (6.9.8, 2026-11-13, MIT) offers a keyboard-reachable panel: `Mod-Shift-m` opens it, and `F8` moves to the next diagnostic. The panel is a `role="listbox"` labelled "Diagnostics", with `aria-selected`/`aria-activedescendant` ([lint.ts](https://github.com/codemirror/lint/blob/main/src/lint.ts), lines 334–337, 562–626) **[primary]**. Overleaf's spelling marks are plain `Decoration.mark({ class: 'ol-cm-spelling-error' })` with no ARIA ([misspelled-words.ts](https://github.com/overleaf/overleaf/blob/main/services/web/frontend/js/features/source-editor/extensions/spelling/misspelled-words.ts)) **[primary]**.
- **Suggested design [inference].**
  - Draw the squiggle as a decoration.
  - Also expose misspellings as lint diagnostics with severity `info` and source "spelling", so keyboard and screen-reader users get the panel, `F8` navigation, and suggestions as diagnostic actions.
  - Add a text alternative to the squiggle, such as a `title` or visually hidden text, only if testing shows it helps.
  - Never rely on colour alone. The squiggle shape already does this.

## Not settled

1. **Hunspell WASM cost in a browser worker.** No primary source gives load time, memory or words per second for de, es or fr. This needs a measurement in the target browsers, especially German, whose compounding makes `suggest` slow in Hunspell.
2. **Compressed sizes per language.** I found only secondary figures (npm tarballs, an add-on zip). The exact gzip or Brotli size of each chosen `.aff` + `.dic`, and of a release (`-g0`) Hunspell `.wasm`, must be measured after building.
3. **German source obligation.** It is unclear whether serving igerman98's generated `.aff`/`.dic` under GPL-3 also needs igerman98's source lists ("preferred form for modification") to be offered. Linking the upstream source at j3e.de is the safe course. Whether `dictionary-de` 3.0.0 is igerman98 20161207 or another release was not confirmed: its license says "1999-2016", and a 2021 PR mentions "20180701".
4. **French version.** The current upstream version and download page could not be read, because grammalecte.net returned 404 for both pages tried. Distributions ship 7.7, wooorm ships 7.5, and the exact upstream files for 7.7 were not confirmed. I also did not check whether the MPL-2.0 header in the files carries an "Incompatible With Secondary Licenses" notice. I believe it does not, but this is unverified.
5. **Overleaf's en_GB origin and license.** Debian's copyright file lumps it under SCOWL's notice, but its size suggests LibreOffice's separate en_GB list. Not resolved.
6. **Browser spell check in Chrome 152.** One open forum report says it fails inside CodeMirror on plain Chrome 152. CodeMirror's author could not reproduce it. Firefox desktop behaviour with CodeMirror 6 was not found in any source.
7. **Screen reader support** for `aria-invalid="spelling"` on inline spans, and for lint diagnostics used as spelling marks, was not found in any source. It needs testing with NVDA, JAWS and VoiceOver.
8. **`hunspell-wasm` in a browser.** Whether `createHunspellFromStrings` runs in a browser worker without Node shims is untested. This does not matter if the module is built in-house.
9. **`typo-js` 2.0.0** was released two weeks ago. Its German behaviour and memory use have no published measurements.
