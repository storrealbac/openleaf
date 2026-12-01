// ESLint rule `openleaf/no-fallback-destination`: a missing value is a ConfigError, not another
// address. 9a58c36: the first production build carried `import.meta.env['VITE_ASSETS_BASE_URL'] ??
// 'http://localhost:5190/'`, and every visitor's browser was sent to its own machine for the TeX files.
//
// Reported, where a value falls back (the right of `??` or `||`, or a default value of a parameter
// or a destructured name) to a string or template literal that is:
//   - an address on this machine (localhost, 127.x.x.x, [::1]; with or without a scheme), anywhere:
//     shipped code never means the visitor's own machine;
//   - any http(s):// or ws(s):// address, when the value it stands in for is configuration: the
//     left side reads import.meta.env, process.env, or a member of a variable named `env`/`*Env`.
//
// Not reported, on purpose: an adapter's own service address as the default of its option
// (`opts.baseUrl ?? 'https://www.googleapis.com'`; tests pass a simulator's address there), a URL
// that is a parsing base (`new URL(path ?? '/', 'http://relay')`), and a named default constant
// (`?? DEFAULT_HOST`, `value === undefined ? DEFAULT_SOURCE_REPOSITORY_URL : value`), which is
// declared and documented once.
//
// Not caught: a loopback address in a named constant used as the fallback (`?? DEV_ASSETS`), a
// fallback written as `if (!x) x = '...'` or a ternary, and a public address standing in for a
// value that reached the module as an option of another name (`config.assets ?? 'https://...'`).
// The rule follows no data flow and uses no type information.

const LOOPBACK = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i;
const ADDRESS = /^(?:https?|wss?):\/\//i;

/** The literal text a value starts with, or null when it is not a string literal. */
function leadingText(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') return node.quasis[0]?.value.cooked ?? null;
  return null;
}

/** True when the expression reads configuration: import.meta.env, process.env, env[...] or fooEnv.x. */
function readsConfiguration(node) {
  if (!node || typeof node.type !== 'string') return false;
  if (node.type === 'MemberExpression') {
    const object = node.object;
    const isEnvName = !node.computed && node.property.type === 'Identifier' && node.property.name === 'env';
    if (isEnvName && object.type === 'MetaProperty') return true;
    if (isEnvName && object.type === 'Identifier' && object.name === 'process') return true;
    if (object.type === 'Identifier' && /^env$|Env$/.test(object.name)) return true;
  }
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      if (child.some((c) => readsConfiguration(c))) return true;
    } else if (child && typeof child === 'object' && readsConfiguration(child)) {
      return true;
    }
  }
  return false;
}

/** @type {import('eslint').Rule.RuleModule} */
export const noFallbackDestinationRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Forbid an address literal as the stand-in for a missing value.' },
    schema: [],
    messages: {
      loopback:
        "'{{text}}' stands in for a missing value and points at the visitor's own machine (9a58c36 shipped one). A missing value is a ConfigError, not another address: report it and leave the service off.",
      configured:
        "'{{text}}' stands in for a missing configuration value. A missing value is a ConfigError, not another address: let the configuration's one reader report it, or declare a named, documented default there.",
    },
  },
  create(context) {
    function check(fallback, configured) {
      const text = leadingText(fallback);
      if (text === null) return;
      if (LOOPBACK.test(text)) context.report({ node: fallback, messageId: 'loopback', data: { text } });
      else if (configured() && ADDRESS.test(text)) context.report({ node: fallback, messageId: 'configured', data: { text } });
    }
    return {
      LogicalExpression(node) {
        if (node.operator === '??' || node.operator === '||') check(node.right, () => readsConfiguration(node.left));
      },
      AssignmentPattern(node) {
        check(node.right, () => false);
      },
    };
  },
};
