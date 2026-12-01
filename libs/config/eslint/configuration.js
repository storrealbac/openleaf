const SHIPPED = ['packages/**', 'libs/*/src/**', 'apps/web/app/**', 'apps/relay/src/**', 'apps/relay-node/src/**'];

const READERS = [
  'apps/web/app/config.ts',
  'apps/relay-node/src/main.ts',
  'libs/testing/src/layers.ts',
];

const READ = 'openleaf/config-read-once';

const readOnce = (readIn) => ({ [READ]: ['error', { readIn }] });

export function configurationBlocks(testFiles) {
  const ignores = [...testFiles, '**/*.config.{js,mjs,cjs,ts,mts}', ...READERS];
  return [
    {
      files: SHIPPED,
      ignores,
      rules: readOnce("the program's one reader (apps/web/app/config.ts for the web app, apps/relay-node/src/main.ts for the Node relay)"),
    },
    { files: ['apps/web/app/**'], ignores, rules: readOnce('apps/web/app/config.ts') },
    { files: ['apps/relay-node/src/**'], ignores, rules: readOnce('apps/relay-node/src/main.ts') },
    { files: ['apps/relay/src/**'], ignores, rules: readOnce("the Worker's env binding, checked in apps/relay/src/index.ts") },
    {
      files: SHIPPED,
      ignores: [...testFiles, '**/*.config.{js,mjs,cjs,ts,mts}'],
      rules: { 'openleaf/no-fallback-destination': 'error' },
    },
    {
      files: SHIPPED,
      ignores: [...testFiles, '**/*.config.{js,mjs,cjs,ts,mts}', 'apps/web/app/composition/page-hooks.ts'],
      rules: { 'openleaf/test-hooks-in-composition': 'error' },
    },
  ];
}
