# Third-party notices: report

Written by `node apps/web/scripts/notices.ts` (do not edit by hand; run it again after any change to
`pnpm-lock.yaml`). Lockfile SHA-256: `8b7dc8d471e636c7b055fae78cfffb5a6f0e34a1645b904eabd8581faba34ebe`.

Packages that ship: **89** (7 of them shown by entries of their own on the page).

## Licences declared

| Licence | Packages |
|---|---:|
| `MIT` | 77 |
| `Apache-2.0` | 2 |
| `AGPL-3.0-or-later` | 2 |
| `(MIT AND BSD)` | 2 |
| `(GPL-2.0 OR GPL-3.0)` | 1 |
| `(GPL-3.0 OR LGPL-3.0 OR MPL-1.1)` | 1 |
| `MPL-2.0` | 1 |
| `(LGPL-2.0 OR GPL-2.0 OR MPL-1.1)` | 1 |
| `ISC` | 1 |
| `0BSD` | 1 |

## Needs a look

| Package | Licence | Why | Pulled in by |
|---|---|---|---|
| `react-remove-scroll-bar@2.3.8` | `MIT` | no licence or notice file in the package | react-remove-scroll |

## Looked at and accepted

- `codemirror-lang-latex@0.6.2`: AGPL-3.0-or-later: compatible with the app’s AGPL-3.0-only (the design chose it knowing this); its text is the AGPL-3.0 text the app ships anyway.
- `texlyre-busytex@1.4.1`: AGPL-3.0-or-later: as above. Its JavaScript is not imported by the app; the engine the app loads is the WebAssembly build of the same project, listed with the TeX engine.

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
