// Shared ESLint flat config. The repository root's eslint.config.js calls
// openleafConfig({ rootDir }). Rules:
//   - openleaf/boundaries: the hexagon's import rules (see ./boundaries.js)
//   - i18next/no-literal-string: no literal text in JSX; text goes through @lib/i18n
//   - no default exports, no `any`, no @ts-ignore
import js from '@eslint/js';
import i18next from 'eslint-plugin-i18next';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { boundariesRule } from './boundaries.js';

/** Files that frameworks require to have a default export. */
const DEFAULT_EXPORT_ALLOWED = [
  '**/*.config.{js,mjs,cjs,ts,mts}',
  '**/.storybook/**',
  '**/*.stories.{ts,tsx}',
  'apps/web/app/root.tsx',
  'apps/web/app/routes.ts',
  'apps/web/app/routes/**',
  'eslint.config.js',
];

const TEST_FILES = ['**/*.test.{ts,tsx,mjs,js}', '**/test/**', 'tests/**'];

/** @param {{ rootDir: string }} options */
export function openleafConfig({ rootDir }) {
  return tseslint.config(
    {
      ignores: [
        'spikes/**',
        // Agent worktrees are whole copies of the repository nested inside it.
        '.claude/**',
        '**/node_modules/**',
        '**/dist/**',
        '**/build/**',
        '**/vendor/**',
        '**/.react-router/**',
        '**/storybook-static/**',
        '**/.turbo/**',
        '**/test-results/**',
        '**/playwright-report/**',
        '**/__screenshots__/**',
        'libs/config/test/fixtures/**',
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
      plugins: { openleaf: { rules: { boundaries: boundariesRule } } },
      rules: {
        'openleaf/boundaries': ['error', { rootDir }],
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
      // Config files, test setup and scripts are not part of the hexagon.
      files: ['**/*.config.{js,mjs,cjs,ts,mts}', '**/.storybook/**', '**/scripts/**', '**/bin/**'],
      rules: { 'openleaf/boundaries': 'off' },
    },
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
      // Tests and stories may use literal text; shipped UI may not.
      files: [...TEST_FILES, '**/*.stories.{ts,tsx}'],
      rules: { 'i18next/no-literal-string': 'off' },
    },
  );
}
