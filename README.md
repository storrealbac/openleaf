<p align="center">
  <a href="https://openleaf.seba.zip">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/wordmark-dark.svg">
      <img src=".github/readme/wordmark.svg" alt="Openleaf" width="300">
    </picture>
  </a>
</p>

<p align="center">
  <b>A LaTeX editor that compiles in your browser.</b><br>
  No account, no queue, no compile timeout.
</p>

<p align="center">
  <a href="https://openleaf.seba.zip"><b>Open the editor</b></a> ·
  <a href="https://openleaf.seba.zip/privacy">Privacy</a> ·
  <a href="https://openleaf.seba.zip/licenses">Licenses</a>
</p>

<p align="center">
  <a href="https://github.com/storrealbac/openleaf/actions/workflows/selftest.yml"><img src="https://github.com/storrealbac/openleaf/actions/workflows/selftest.yml/badge.svg?branch=main" alt="selftest"></a>
</p>

<p align="center">
  <a href="https://openleaf.seba.zip">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/readme/editor-dark.png">
      <img src=".github/readme/editor-light.png" alt="The Openleaf editor: the files of a project, the LaTeX source of an article and its compiled PDF, side by side" width="900">
    </picture>
  </a>
</p>

Openleaf runs TeX Live 2026 inside the browser tab, as WebAssembly. Your document compiles on your own
computer, for as long as it needs, and no server ever receives it. Projects are kept in the browser and, if
you choose, in your own Google Drive. The site itself is static files.

Free software under the AGPL-3.0. Not affiliated with Overleaf; it imports the zips Overleaf exports.

## What you get

- **Three engines over TeX Live 2026.** pdfLaTeX, XeLaTeX and LuaLaTeX, with BibTeX and Biber. The browser
  fetches the files a document asks for, out of about 156,000, and keeps them in its cache.
- **A compile loop for editing.** Auto-compile, draft mode, stopping at the first error. Errors and warnings
  come with their file and line, and you jump from a line of the source to its place in the PDF, and back.
- **Code mode and visual mode.** CodeMirror 6 with completion of commands, labels, citations and files from
  the whole project; or headings, lists, formulas, tables and figures drawn in place over the same source.
  Vim and Emacs key bindings.
- **Writing aids.** Spell check on your device in English (US and UK), Spanish, German and French, a palette
  of math symbols, a command palette and a word count counted the way texcount counts.
- **Working together.** Sharing by email through Google Drive, and live editing with cursors, comments,
  tracked changes and chat. Encryption happens in the browser: the relay forwards frames it cannot read.
- **A history of versions.** Name one, compare two, restore a version or a single file.
- **Projects.** Zip import and export, PDF download, public-domain templates, tags, archive and trash.
- **References from Zotero.** A library or a collection as a `.bib` file that you refresh when it changes.

The interface is in English, Spanish, German and French, light or dark.

## Where your data goes

```mermaid
flowchart TB
  site["Static site"] -->|"the app"| browser
  tex["TeX file server"] -->|"packages and fonts, on demand"| browser
  subgraph browser["Your browser"]
    direction LR
    engine["TeX Live 2026 (WebAssembly)"]
    editor["Editor and PDF viewer"]
    store[("Projects (IndexedDB)")]
    editor --> engine
    editor --> store
  end
  browser <-->|"encrypted frames"| relay["Relay"]
  browser <-->|"only if you sign in"| drive["Your Google Drive"]
  browser -->|"only with your key"| zotero["Zotero"]
```

The TeX file server sees which files your browser asks for, never a document. The relay sees your IP
address, a random room code, and when and how much is sent: every frame is encrypted (AES-GCM) with the
project's room key, which the relay never gets, and it stores nothing. Google Drive and Zotero are contacted
only if you sign in or connect a key. There is no analytics, advertising or tracking code. The whole account
is on the [Privacy page](https://openleaf.seba.zip/privacy).

## Run it locally

You need Node 24.14.1 and Bun 1.4.5.

```sh
bun install
(cd infra/texlive && bun run prepare-assets)   # once: downloads TeX Live 2026 and builds infra/texlive/vendor/site/, about 3.4 GB
(cd infra/texlive && bun run serve)            # the TeX files on http://localhost:5190; leave it running
bun run dev                                    # the app on http://localhost:5200, in another terminal
```

That is the editor with projects in the browser. Google Drive, sharing and live editing are off until you
give the app a Google OAuth client id and a relay: [`apps/web/README.md`](apps/web/README.md), "Settings".

## Hosting your own

Three parts, none of which holds a document:

1. **The site**: `cd apps/web && bun run build` writes static files to `apps/web/build/client`. Its variables
   are in [`apps/web/README.md`](apps/web/README.md); the host must apply the rewrites of `_redirects` and
   should send the headers of [`infra/release/headers.md`](infra/release/headers.md).
2. **The TeX files**: `infra/texlive/vendor/site/` on any static host that answers the site's origin with
   CORS headers and caches for a long time ([`infra/texlive/README.md`](infra/texlive/README.md)).
3. **The relay**, only for live editing: a Cloudflare Worker ([`apps/relay`](apps/relay/README.md)), or the
   same relay on Node, in a container ([`apps/relay-node`](apps/relay-node/README.md)).

[`infra/release/README.md`](infra/release/README.md) is the deployment of
[openleaf.seba.zip](https://openleaf.seba.zip) on Cloudflare's free plan, step by step. If you serve a
changed Openleaf to others, the AGPL asks you to offer them its source: set `VITE_SOURCE_REPOSITORY_URL` to
your repository, and the Licenses page and the footer link it.

## Contributing

Work on a branch and open a pull request: a push to `main` publishes the site.
[`CONTRIBUTING.md`](CONTRIBUTING.md) has the tests, the layout and the import rules;
[`AGENTS.md`](AGENTS.md) has the house rules, for people and coding agents alike.

## License

[AGPL-3.0-only](LICENSE). Copyright (C) 2026 Sebastián Torrealba and the Openleaf contributors.

The templates of the gallery are dedicated to the public domain (CC0 1.0). The parts that come from others
keep their own licenses: the [Licenses page](https://openleaf.seba.zip/licenses) shows every notice.
