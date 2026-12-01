const ENTRIES = [
  {
    name: '@lib/pdf-viewer',
    allowedIn: ['apps/web/app/features/workspace/pdf-viewer.client.ts'],
    message:
      'PDF.js runs only in the browser, and prerendering evaluates what a page imports. Use PdfViewer from app/lazy/pdf-viewer.tsx, which loads features/workspace/pdf-viewer.client.ts in the browser.',
  },
  {
    name: '@lib/math',
    allowedIn: ['apps/web/app/composition/**'],
    message:
      'MathJax is loaded on demand by composition/math-engine.ts, so no page downloads it at first. Take the math loader from the services instead.',
  },
  {
    name: '@lib/spell-hunspell',
    allowedIn: ['apps/web/app/composition/**'],
    message:
      'Hunspell and its dictionaries are loaded on demand by composition/spell-engine.ts, so no page downloads them at first. Take the spell check from the services instead.',
  },
  {
    name: '@lib/compiler-busytex',
    allowedIn: ['apps/web/app/composition/**'],
    message:
      'The engine adapter is wired once, in the composition, and the public pages must not reach it. Take the compiler from the services instead.',
  },
  {
    name: '@lib/i18n/bundled',
    allowedIn: ['apps/web/app/routes/public-layout.tsx'],
    message:
      "This entry bundles every language's catalogs; only the public layout's build-time loader may import it. Import from @lib/i18n, which fetches the active language's catalogs.",
  },
];

const RULE = '@typescript-eslint/no-restricted-imports';

function ruleFor(entries) {
  const paths = entries.map(({ name, message }) => ({ name, message, allowTypeImports: true }));
  return { [RULE]: ['error', { paths }] };
}

export function webEntryBlocks(testFiles) {
  const places = [...new Set(ENTRIES.flatMap((e) => e.allowedIn))];
  return [
    { files: ['apps/web/app/**'], ignores: [...testFiles, ...places], rules: ruleFor(ENTRIES) },
    ...places.map((place) => ({
      files: [place],
      ignores: testFiles,
      rules: ruleFor(ENTRIES.filter((e) => !e.allowedIn.includes(place))),
    })),
  ];
}
