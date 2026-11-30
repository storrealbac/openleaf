# Third-party notices: report

Written by `node apps/web/scripts/notices.ts` (do not edit by hand; run it again after any change to
`pnpm-lock.yaml`). Lockfile SHA-256: `8c58201c7881a15131d993c8de84d16c0a5499b9dc0952e02d1335078b9a0cba`.

Packages that ship: **107** (9 of them shown by entries of their own on the page).

## Licences declared

| Licence | Packages |
|---|---:|
| `MIT` | 82 |
| `BlueOak-1.0.0` | 8 |
| `Apache-2.0` | 7 |
| `AGPL-3.0-or-later` | 2 |
| `(MIT AND BSD)` | 2 |
| `(GPL-2.0 OR GPL-3.0)` | 1 |
| `(GPL-3.0 OR LGPL-3.0 OR MPL-1.1)` | 1 |
| `MPL-2.0` | 1 |
| `(LGPL-2.0 OR GPL-2.0 OR MPL-1.1)` | 1 |
| `ISC` | 1 |
| `0BSD` | 1 |

## Needs a look

Nothing.

## Looked at and accepted

- `codemirror-lang-latex@0.6.2`: AGPL-3.0-or-later: compatible with the app’s AGPL-3.0-only (the design chose it knowing this); its text is the AGPL-3.0 text the app ships anyway.
- `texlyre-busytex@1.4.1`: AGPL-3.0-or-later: as above. Its JavaScript is not imported by the app; the engine the app loads is the WebAssembly build of the same project, listed with the TeX engine.

## Licence texts downloaded (the package ships none)

- `react-remove-scroll-bar@2.3.8`: `infra/release/licenses/react-remove-scroll-bar/LICENSE`. The package ships no licence file; its text was downloaded on 2026-11-30 from https://raw.githubusercontent.com/theKashey/react-remove-scroll-bar/7301c160fda44cb8cf2b9fdfde61efad35736196/LICENSE (sha256 a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84).

## Not counted

- `@lezer/generator`: listed by libs/editor but imported by no file: a grammar build tool.
- `@lib/config`: ESLint, TypeScript and Vitest settings; its Tailwind preset is our own CSS (AGPL-3.0, this repository).
- `@napi-rs/canvas`: an optional dependency of pdfjs-dist for rendering in Node; the browser build never loads it.
- `@react-router/node`: used by React Router while the public pages are prerendered (ssr: false): no server ships.
- `isbot`: used by React Router’s default server entry while prerendering only.
- `tailwindcss` is counted, but its own dependencies are not: its preflight and utilities are compiled into the stylesheet; the compiler itself is a build tool.
- `shadcn` is counted, but its own dependencies are not: only shadcn/tailwind.css is imported (libs/ui/src/styles/globals.css); the CLI is a build tool.
- `tw-animate-css` is counted, but its own dependencies are not: CSS imported by libs/ui/src/styles/globals.css.
- Every `devDependencies` entry of every workspace package.

## Not found in node_modules

Nothing.

## Not in pnpm-lock.yaml under that version

Nothing.
