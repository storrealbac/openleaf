import js from '@eslint/js';
import i18next from 'eslint-plugin-i18next';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { boundariesRule } from './boundaries.js';
import { configReadOnceRule } from './config-read-once.js';
import { configurationBlocks } from './configuration.js';
import { noFallbackDestinationRule } from './no-fallback-destination.js';
import { testHooksInCompositionRule } from './test-hooks-in-composition.js';
import { noUnhandledChainRule } from './no-unhandled-chain.js';
import { webEntryBlocks } from './web-entries.js';

const DEFAULT_EXPORT_ALLOWED = [
  '**/*.config.{js,mjs,cjs,ts,mts}',
  'apps/web/app/root.tsx',
  'apps/web/app/routes.ts',
  'apps/web/app/routes/**',
  'apps/relay/src/index.ts',
  'eslint.config.js',
];

const TEST_FILES = ['**/*.test.{ts,tsx,mjs,js}', '**/test/**', 'tests/**'];

export function openleafConfig({ rootDir }) {
  return tseslint.config(
    {
      ignores: [
        'spikes/**',
        '.claude/**',
        '**/node_modules/**',
        '**/dist/**',
        '**/build/**',
        '**/vendor/**',
        '**/.react-router/**',
        '**/.turbo/**',
        '**/test-results/**',
        '**/playwright-report/**',
        'libs/config/test/fixtures/**',
        '**/worker-configuration.d.ts',
      ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      languageOptions: {
        ecmaVersion: 2024,
        sourceType: 'module',
        globals: { ...globals.browser, ...globals.node },
      },
      linterOptions: { reportUnusedDisableDirectives: 'error' },
      plugins: {
        openleaf: {
          rules: {
            boundaries: boundariesRule,
            'no-unhandled-chain': noUnhandledChainRule,
            'config-read-once': configReadOnceRule,
            'no-fallback-destination': noFallbackDestinationRule,
            'test-hooks-in-composition': testHooksInCompositionRule,
          },
        },
      },
      rules: {
        'openleaf/boundaries': ['error', { rootDir }],
        'no-empty': ['error', { allowEmptyCatch: true }],
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true, 'ts-nocheck': true }],
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
        'no-restricted-syntax': [
          'error',
          { selector: 'ExportDefaultDeclaration', message: 'Use named exports.' },
          {
            selector: "ExportNamedDeclaration > ExportSpecifier[exported.name='default']",
            message: 'Use named exports.',
          },
        ],
      },
    },
    {
      files: ['**/*.config.{js,mjs,cjs,ts,mts}', '**/scripts/**', '**/bin/**'],
      rules: { 'openleaf/boundaries': 'off' },
    },
    {
      files: ['packages/*/src/**', 'libs/*/src/**', 'apps/web/app/**'],
      ignores: TEST_FILES,
      rules: { 'openleaf/no-unhandled-chain': 'error' },
    },
    ...webEntryBlocks(TEST_FILES),
    ...configurationBlocks(TEST_FILES),
    {
      files: DEFAULT_EXPORT_ALLOWED,
      rules: { 'no-restricted-syntax': 'off' },
    },
    {
      files: ['**/*.{jsx,tsx}'],
      plugins: { 'react-hooks': reactHooks, i18next },
      rules: {
        ...reactHooks.configs.recommended.rules,
        'i18next/no-literal-string': ['error', { mode: 'jsx-text-only' }],
      },
    },
    {
      files: TEST_FILES,
      rules: { 'i18next/no-literal-string': 'off' },
    },
    {
      files: TEST_FILES,
      ignores: ['**/test/databases.ts'],
      rules: {
        'no-restricted-properties': [
          'error',
          {
            object: 'indexedDB',
            property: 'deleteDatabase',
            message:
              "Let the package's test/databases.ts delete test databases (name them with its freshDbName): it waits while a closing connection blocks the delete and fails only after 5 s, where a copy fails on 'blocked' or hangs.",
          },
        ],
      },
    },
  );
}
