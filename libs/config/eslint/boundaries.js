// ESLint rule `openleaf/boundaries`: the hexagon's import rules.
//
//   packages/domain       imports only itself
//   packages/application  imports itself and @core/domain
//   packages/relay-core   imports only itself
//   packages/*            import no vendor package (only `vitest`, inside tests and any testing/ under src/;
//                         relay-core's tests under test/ may also use `ws` and `node:` modules to
//                         run the contract suite against an in-process relay)
//   libs/<x>              import packages/*, itself, and the shared @lib/ui, @lib/i18n, @lib/config;
//                         never another adapter; only libs/transport-relay imports packages/relay-core
//   apps/*, tests/, infra/ import anything (apps/relay and apps/relay-node adapt relay-core)
//
// Relative imports are resolved against the importing file, so `../../pdf-viewer/src`
// is caught the same way as `@lib/pdf-viewer`.
import { dirname, relative, resolve, sep } from 'node:path';

const SHARED_LIBS = new Set(['ui', 'i18n', 'config']);
/** Core packages only some adapters may import: the relay's rules are for the relay transport alone. */
const RESTRICTED_CORE = { 'relay-core': new Set(['transport-relay']) };
const CORE_ALLOWED = {
  domain: new Set(['domain']),
  application: new Set(['application', 'domain']),
  'relay-core': new Set(['relay-core']),
};
/** Vendor imports a package's own test/ folder may use, beyond `vitest`. */
const TEST_VENDOR_ALLOWED = {
  'relay-core': (source) => source === 'ws' || source.startsWith('node:'),
};

/**
 * Which workspace area a repo-relative path belongs to.
 * @param {string} rel posix path relative to the repo root
 * @returns {{ area: 'packages' | 'libs' | 'apps' | 'infra' | 'tests' | 'other', name: string | null }}
 */
function zoneOf(rel) {
  const parts = rel.split('/');
  const [first, second] = parts;
  if (first === '..' || first === undefined) return { area: 'other', name: null };
  if (first === 'packages' || first === 'libs' || first === 'apps' || first === 'infra') {
    return { area: first, name: second ?? null };
  }
  if (first === 'tests') return { area: 'tests', name: null };
  return { area: 'other', name: null };
}

/**
 * Map an import specifier to a workspace zone, or `vendor` for npm packages.
 * @param {string} source
 * @param {string} fileDir absolute
 * @param {string} rootDir absolute
 */
function targetOf(source, fileDir, rootDir) {
  if (source.startsWith('.') || source.startsWith('/')) {
    const abs = resolve(fileDir, source);
    return zoneOf(relative(rootDir, abs).split(sep).join('/'));
  }
  const scoped = /^@(core|lib|app|infra)\/([^/]+)/.exec(source);
  if (scoped) {
    const [, scope, name] = scoped;
    if (scope === 'core') return { area: 'packages', name: name ?? null };
    if (scope === 'lib') return { area: 'libs', name: name ?? null };
    if (scope === 'app') return { area: 'apps', name: name ?? null };
    return { area: 'infra', name: name ?? null };
  }
  if (source.startsWith('#')) return { area: 'self', name: null };
  return { area: 'vendor', name: source };
}

// A package's slice keeps its fakes and contract suites in its own `testing/` folder
// (packages/application/src/features/compile/testing/), so that folder is test code at any depth.
function isTestFile(rel) {
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) ||
    rel.includes('/src/testing/') ||
    /^packages\/[^/]+\/src\/(?:[^/]+\/)*testing\//.test(rel) ||
    rel.includes('/test/')
  );
}

/** @type {import('eslint').Rule.RuleModule} */
export const boundariesRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Enforce the hexagonal import rules between packages/, libs/ and apps/.' },
    schema: [
      {
        type: 'object',
        properties: { rootDir: { type: 'string' } },
        required: ['rootDir'],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { rootDir } = context.options[0];
    const filename = context.filename;
    const rel = relative(rootDir, filename).split(sep).join('/');
    const from = zoneOf(rel);
    if (from.area !== 'packages' && from.area !== 'libs') return {};
    const fileDir = dirname(filename);

    /** @param {import('estree').Node & { source?: unknown }} node */
    function check(node) {
      const literal = node.source;
      if (!literal || typeof literal !== 'object' || !('value' in literal)) return;
      const source = literal.value;
      if (typeof source !== 'string') return;
      const to = targetOf(source, fileDir, rootDir);
      const problem = violation(from, to, source, rel);
      if (problem) context.report({ node, message: problem });
    }

    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};

/**
 * @returns {string | null} an error message, or null when allowed
 */
function violation(from, to, source, rel) {
  if (to.area === 'self') return null;
  if (from.area === 'packages') {
    const allowed = CORE_ALLOWED[from.name] ?? new Set([from.name]);
    if (to.area === 'packages') {
      if (allowed.has(to.name)) return null;
      return `packages/${from.name} may not import packages/${to.name} ('${source}'). The application layer imports the domain, nothing else crosses.`;
    }
    if (to.area === 'vendor') {
      if ((source === 'vitest' || source.startsWith('vitest/')) && isTestFile(rel)) return null;
      if (rel.startsWith(`packages/${from.name}/test/`) && TEST_VENDOR_ALLOWED[from.name]?.(source)) return null;
      return `packages/${from.name} may not import the vendor package '${source}'. The core is pure TypeScript; put technology in an adapter under libs/.`;
    }
    return `packages/${from.name} may not import '${source}' (outside packages/).`;
  }
  // from libs/
  if (to.area === 'packages' && to.name !== null && Object.hasOwn(RESTRICTED_CORE, to.name)) {
    if (RESTRICTED_CORE[to.name].has(from.name)) return null;
    return `libs/${from.name} may not import packages/${to.name} ('${source}'). Only libs/${[...RESTRICTED_CORE[to.name]].join(', libs/')} may.`;
  }
  if (to.area === 'packages' || to.area === 'vendor') return null;
  if (to.area === 'libs') {
    if (to.name === from.name || SHARED_LIBS.has(to.name)) return null;
    return `libs/${from.name} may not import libs/${to.name} ('${source}'). Adapters never import each other; only @lib/ui, @lib/i18n and @lib/config are shared.`;
  }
  return `libs/${from.name} may not import '${source}' (apps/, infra/ and tests/ are off limits to libs/).`;
}
