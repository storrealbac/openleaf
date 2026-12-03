import { dirname, relative, resolve, sep } from 'node:path';

const SHARED_LIBS = new Set(['ui', 'i18n', 'config']);
const RESTRICTED_CORE = { 'relay-core': new Set(['transport-relay']) };
const CORE_ALLOWED = {
  domain: new Set(['domain']),
  application: new Set(['application', 'domain']),
  'relay-core': new Set(['relay-core']),
};
const TEST_VENDOR_ALLOWED = {
  'relay-core': (source) => source === 'ws' || source.startsWith('node:'),
};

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

function isTestFile(rel) {
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) ||
    rel.includes('/src/testing/') ||
    /^packages\/[^/]+\/src\/(?:[^/]+\/)*testing\//.test(rel) ||
    rel.includes('/test/')
  );
}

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

const APPLICATION_SRC = 'packages/application/src/';
const BARRELS = new Set(['index', 'ports/index', 'testing/index', 'testing/fakes']);
const PACKAGE_ENTRIES = { '': 'index', '/testing': 'testing/index', '/fakes': 'testing/fakes' };

const SLICE_EXCEPTIONS = [
  { from: 'shared/ports/project-document', to: 'features/references/reference-source-port', typeOnly: true },
  { from: 'shared/ports/project-document', to: 'features/spelling/spell-check-port', typeOnly: true },
  { from: 'shared/testing/memory-project-document', to: 'features/spelling/spell-check-port', typeOnly: false },
];

function isTypeOnly(node) {
  if (node.importKind === 'type' || node.exportKind === 'type') return true;
  const specifiers = node.specifiers ?? [];
  return specifiers.length > 0 && specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type');
}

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

function sliceOf(path) {
  const match = /^features\/([^/]+)\/(.+)$/.exec(path);
  return match ? { slice: match[1], inner: match[2] } : null;
}

const inTestingFolder = (path) => /(^|\/)testing\//.test(path);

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
  if (from.startsWith('use-cases/') && !test && toSlice && !inTestingFolder(toSlice.inner)) {
    const { inner } = toSlice;
    if (inner === 'api' || /^[^/]+-port$/.test(inner)) return null;
    return `use-cases/ may import features/${toSlice.slice} only through its api.ts or its *-port.ts files, not '${source}'. A use case composes slices; export what it needs from features/${toSlice.slice}/api.ts.`;
  }
  if (fromSlice && to.startsWith('ports/')) {
    return `features/${fromSlice.slice} may not import '${source}': src/ports/ holds only the public barrel. Put the port in its slice as a *-port.ts file, or in shared/ports/ when two slices use it.`;
  }
  if (!test && inTestingFolder(to)) {
    return `Shipped code may not import the testing/ folder '${source}'. Fakes and contract suites are for tests; take the port as a parameter so the composition passes the real adapter.`;
  }
  return null;
}
