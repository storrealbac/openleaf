// Where configuration may be read. Each program reads its configuration in one module, checks it
// there, and passes the values down as options (AGENTS.md, "One source per destination").
// A missing value is a ConfigError, never another address. The end-to-end test globals are
// configuration too, read in composition/page-hooks.ts. Tests, config files, scripts and
// infra/ are tooling: they are outside these blocks.

/** Shipped code of every program. */
const SHIPPED = ['packages/**', 'libs/*/src/**', 'apps/web/app/**', 'apps/relay/src/**', 'apps/relay-node/src/**'];

/** The one reader of each program, and the tooling that lives in a src folder. */
const READERS = [
  // The web app: reads import.meta.env, key by key, into BUILD_CONFIG.
  'apps/web/app/config.ts',
  // The Node relay: hands process.env to parseRelayEnv (src/env.ts), which takes it as an argument.
  'apps/relay-node/src/main.ts',
  // The self-test runner's layers read SELFTEST_CONCURRENCY; libs/testing is tooling, never shipped.
  'libs/testing/src/layers.ts',
];

const READ = 'openleaf/config-read-once';

/** @param {string} readIn */
const readOnce = (readIn) => ({ [READ]: ['error', { readIn }] });

/**
 * Flat config blocks for the configuration rules.
 * @param {string[]} testFiles globs of test files, which set up whatever environment they need
 */
export function configurationBlocks(testFiles) {
  const ignores = [...testFiles, '**/*.config.{js,mjs,cjs,ts,mts}', ...READERS];
  return [
    {
      // 9a58c36, and two features that read the build's environment themselves until 69b2d94.
      files: SHIPPED,
      ignores,
      rules: readOnce("the program's one reader (apps/web/app/config.ts for the web app, apps/relay-node/src/main.ts for the Node relay)"),
    },
    { files: ['apps/web/app/**'], ignores, rules: readOnce('apps/web/app/config.ts') },
    { files: ['apps/relay-node/src/**'], ignores, rules: readOnce('apps/relay-node/src/main.ts') },
    { files: ['apps/relay/src/**'], ignores, rules: readOnce("the Worker's env binding, checked in apps/relay/src/index.ts") },
    {
      // 9a58c36: a localhost address stood in for a missing VITE_ASSETS_BASE_URL in production.
      // The readers are in scope here: that is where a stand-in would be written.
      files: SHIPPED,
      ignores: [...testFiles, '**/*.config.{js,mjs,cjs,ts,mts}'],
      rules: { 'openleaf/no-fallback-destination': 'error' },
    },
    {
      // d89929d: the Drive simulator switch was read where it was used, and worked in every build.
      files: SHIPPED,
      ignores: [...testFiles, '**/*.config.{js,mjs,cjs,ts,mts}', 'apps/web/app/composition/page-hooks.ts'],
      rules: { 'openleaf/test-hooks-in-composition': 'error' },
    },
  ];
}
