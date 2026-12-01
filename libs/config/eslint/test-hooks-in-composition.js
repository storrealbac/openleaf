// ESLint rule `openleaf/test-hooks-in-composition`: the globals an end-to-end run sets before the
// app loads (`window.__driveSimulator`, `__driveAccount`, `__collabRelays`, `__zoteroSimulator`, and
// any later `__<name>`) are read in one place, apps/web/app/composition/page-hooks.ts, which reads
// them only in a build made with VITE_E2E_HOOKS=1. d89929d: the Drive simulator switch was read
// where it was used, without that gate, and worked in every build, so any page script could
// point the app at another Drive.
//
// Reported: a read of `__<name>` on `window`, `globalThis` or `self` (dot, string index, or
// destructuring), also through a type cast.
//
// Not reported: an assignment to such a global (the composition installs `window.__driveTest` for
// the tests to call; that is a write, gated where it is installed), and a global reached through
// another variable (`const w = window; w.__driveSimulator`), which this rule does not follow.

const GLOBALS = new Set(['window', 'globalThis', 'self']);

function unwrap(node) {
  let n = node;
  while (n.type === 'ChainExpression' || n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSSatisfiesExpression') {
    n = n.expression;
  }
  return n;
}

function isGlobal(node) {
  const n = unwrap(node);
  return n.type === 'Identifier' && GLOBALS.has(n.name);
}

/** The `__<name>` a member expression or object-pattern key names, or null. */
function hookName(key, computed) {
  const k = unwrap(key);
  const name = !computed && k.type === 'Identifier' ? k.name : k.type === 'Literal' && typeof k.value === 'string' ? k.value : null;
  return name !== null && /^__[A-Za-z]/.test(name) ? name : null;
}

/** True when the member expression is the target of a write (`x = ...`, `x += ...`). */
function isWritten(node) {
  let child = node;
  let parent = node.parent;
  while (parent && (parent.type === 'TSAsExpression' || parent.type === 'TSNonNullExpression')) {
    child = parent;
    parent = parent.parent;
  }
  return parent?.type === 'AssignmentExpression' && parent.left === child;
}

/** @type {import('eslint').Rule.RuleModule} */
export const testHooksInCompositionRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Read the end-to-end test globals only in apps/web/app/composition/page-hooks.ts.' },
    schema: [],
    messages: {
      read:
        'Do not read {{name}} here: take it from pageHooks() in apps/web/app/composition/page-hooks.ts, passed down as an option. That is the one place that reads the test globals, and only in a build made with VITE_E2E_HOOKS=1, so a deployed build never lets a page script switch a service (d89929d).',
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (!isGlobal(node.object)) return;
        const name = hookName(node.property, node.computed);
        if (name && !isWritten(node)) context.report({ node, messageId: 'read', data: { name } });
      },
      VariableDeclarator(node) {
        if (node.id.type !== 'ObjectPattern' || !node.init || !isGlobal(node.init)) return;
        for (const property of node.id.properties) {
          if (property.type !== 'Property') continue;
          const name = hookName(property.key, property.computed);
          if (name) context.report({ node: property, messageId: 'read', data: { name } });
        }
      },
    };
  },
};
