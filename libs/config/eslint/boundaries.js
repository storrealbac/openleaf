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
// Inside packages/application/src, the slices keep their boundaries:
//   features/<a>/         imports its own slice, shared/ and @core/domain; another slice only through
//                         its api.ts and its *-port.ts files; another slice's testing/ only from tests
//   features/, shared/    import no barrel (src/index.ts, src/ports/index.ts, src/testing/index.ts,
//                         src/testing/fakes.ts, @core/application) and nothing under use-cases/:
//                         the barrels re-export the slices, so that import is a cycle
//   shared/               imports no slice (the known crossings are in SLICE_EXCEPTIONS below)
//   features/<a>/         imports no file of src/ports/: that folder holds only its index.ts (a barrel);
//                         a port lives in its slice as a *-port.ts file or in shared/ports/
//   shipped code          imports no testing/ folder at any depth, nor src/testing/
//   use-cases/, barrels   import any file of any slice: use-cases/ holds the session orchestrator
//                         (project-session.ts), create-app.ts and the integration tests that run
//                         through them, and is the one place allowed to import every slice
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
      const problem =
        violation(from, to, source, rel) ??
        (rel.startsWith(APPLICATION_SRC) ? sliceViolation(rel, source, fileDir, rootDir, isTypeOnly(node)) : null);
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

// ---- Slices of packages/application ------------------------------------------------------------

const APPLICATION_SRC = 'packages/application/src/';
/** The public entries that re-export the slices, as paths under src/ without the extension. */
const BARRELS = new Set(['index', 'ports/index', 'testing/index', 'testing/fakes']);
/** @core/application's exports, as the barrel each one names. */
const PACKAGE_ENTRIES = { '': 'index', '/testing': 'testing/index', '/fakes': 'testing/fakes' };

/**
 * Imports that break a slice rule today, known and kept until the code moves. Each names the
 * importing file and the imported file (paths under src/, no extension); `typeOnly` keeps a value
 * import of the same file failing.
 */
const SLICE_EXCEPTIONS = [
  // The project document stores the bibliography format and the spelling language; the two types
  // still live in their slices' ports.
  { from: 'shared/ports/project-document', to: 'features/references/reference-source-port', typeOnly: true },
  { from: 'shared/ports/project-document', to: 'features/spelling/spell-check-port', typeOnly: true },
  // The in-memory project document checks a stored spelling language with the slice's guard.
  { from: 'shared/testing/memory-project-document', to: 'features/spelling/spell-check-port', typeOnly: false },
];

/** An import or export that brings in types only (`import type`, or every specifier `type`). */
function isTypeOnly(node) {
  if (node.importKind === 'type' || node.exportKind === 'type') return true;
  const specifiers = node.specifiers ?? [];
  return specifiers.length > 0 && specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type');
}

/**
 * Where an import lands inside packages/application/src, as a path without the extension
 * (a folder import names its index), or null when it lands outside.
 */
function applicationPathOf(source, fileDir, rootDir) {
  const entry = /^@core\/application(\/.*)?$/.exec(source);
  if (entry) return PACKAGE_ENTRIES[entry[1] ?? ''] ?? null;
  if (!source.startsWith('.')) return null;
  const rel = relative(rootDir, resolve(fileDir, source)).split(sep).join('/');
  if (`${rel}/` === APPLICATION_SRC) return 'index';
  if (!rel.startsWith(APPLICATION_SRC)) return null;
  const path = rel.slice(APPLICATION_SRC.length).replace(/\.[cm]?[jt]sx?$/, '');
  return path === 'ports' || path === 'testing' ? `${path}/index` : path;
}

/** @param {string} path under src/ */
function sliceOf(path) {
  const match = /^features\/([^/]+)\/(.+)$/.exec(path);
  return match ? { slice: match[1], inner: match[2] } : null;
}

const inTestingFolder = (path) => /(^|\/)testing\//.test(path);

/**
 * @param {string} rel the importing file, repo-relative, under packages/application/src
 * @returns {string | null} an error message, or null when allowed
 */
function sliceViolation(rel, source, fileDir, rootDir, typeOnly) {
  const to = applicationPathOf(source, fileDir, rootDir);
  if (to === null) return null;
  const from = rel.slice(APPLICATION_SRC.length).replace(/\.[cm]?[jt]sx?$/, '');
  if (SLICE_EXCEPTIONS.some((e) => e.from === from && e.to === to && (typeOnly || !e.typeOnly))) return null;
  const fromSlice = sliceOf(from);
  const fromShared = from.startsWith('shared/');
  const toSlice = sliceOf(to);
  const test = isTestFile(rel);
  const here = fromShared ? 'shared/' : 'a slice';

  if (fromSlice || fromShared) {
    if (BARRELS.has(to)) {
      return `'${source}' is a barrel of @core/application and re-exports every slice, so importing it from ${here} is a cycle. Import the slice's api.ts or port file, or the shared/ file, that it re-exports.`;
    }
    if (to.startsWith('use-cases/')) {
      return `'${source}' is in use-cases/, which imports every slice, so importing it from ${here} is a cycle. Move what you need into shared/ (two or more users) or into the slice that owns it.`;
    }
  }
  if (fromShared && toSlice) {
    return `shared/ may not import the slice file '${source}'. shared/ is the kernel every slice imports, so it names no slice; move the type or function into shared/.`;
  }
  if (fromSlice && toSlice && toSlice.slice !== fromSlice.slice) {
    const { inner } = toSlice;
    if (inTestingFolder(inner)) {
      if (test) return null;
      return `Shipped code of features/${fromSlice.slice} may not import features/${toSlice.slice}'s testing/ folder ('${source}'). Fakes are for tests; take the port as a parameter and let the composition pass the adapter.`;
    }
    if (inner === 'api' || /^[^/]+-port$/.test(inner)) return null;
    return `features/${fromSlice.slice} may import features/${toSlice.slice} only through its api.ts or its *-port.ts files, not '${source}'. The rest of a slice is its own; export what you need from features/${toSlice.slice}/api.ts.`;
  }
  // src/ports/ holds only its barrel (caught above); this guard keeps a port file added there later from becoming
  // a slice's import, which would bring back the layout the slices replaced.
  if (fromSlice && to.startsWith('ports/')) {
    return `features/${fromSlice.slice} may not import '${source}': src/ports/ holds only the public barrel. Put the port in its slice as a *-port.ts file, or in shared/ports/ when two slices use it.`;
  }
  if (!test && inTestingFolder(to)) {
    return `Shipped code may not import the testing/ folder '${source}'. Fakes and contract suites are for tests; take the port as a parameter so the composition passes the real adapter.`;
  }
  return null;
}
