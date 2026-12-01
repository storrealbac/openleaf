// ESLint rule `openleaf/config-read-once`: a program's configuration is read in one place and
// passed down as options.
//
// Reported: a read of `import.meta.env` or `process.env` (also `globalThis.process.env`,
// `process['env']` and destructuring from either). index.js turns the rule on for shipped code
// and names, per area, the one module that reads: apps/web/app/config.ts for the web app,
// apps/relay-node/src/main.ts for the Node relay. A module that reads the environment itself finds
// its own value, or its own stand-in when the value is missing, where no check sees it: 9a58c36
// shipped `http://localhost:5190/` that way, and the spelling and templates features read the
// build's environment themselves until 69b2d94.
//
// Not reported: `import.meta.url` and other `import.meta` fields, any other object's `env`, and
// the environment passed whole to a function (`read(import.meta)`), which this rule cannot follow.

/** @param {import('estree').Node} node */
function unwrap(node) {
  let n = node;
  while (n.type === 'ChainExpression' || n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSSatisfiesExpression') {
    n = n.expression;
  }
  return n;
}

/** @param {import('estree').MemberExpression} node */
function propertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') return node.property.value;
  return null;
}

/** `process`, or `globalThis.process` / `window.process` / `self.process`. */
function isProcess(node) {
  const n = unwrap(node);
  if (n.type === 'Identifier') return n.name === 'process';
  if (n.type !== 'MemberExpression') return false;
  const object = unwrap(n.object);
  return propertyName(n) === 'process' && object.type === 'Identifier' && ['globalThis', 'window', 'self'].includes(object.name);
}

/**
 * Which environment a member expression reads, or null.
 * @param {import('estree').MemberExpression} node
 */
export function environmentRead(node) {
  if (propertyName(node) !== 'env') return null;
  const object = unwrap(node.object);
  if (object.type === 'MetaProperty' && object.meta.name === 'import' && object.property.name === 'meta') return 'import.meta.env';
  if (isProcess(object)) return 'process.env';
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
export const configReadOnceRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Read import.meta.env and process.env only in the module that reads a program\'s configuration.' },
    schema: [
      {
        type: 'object',
        properties: { readIn: { type: 'string' } },
        required: ['readIn'],
        additionalProperties: false,
      },
    ],
    messages: {
      read:
        'Do not read {{what}} here: read it in {{readIn}} and pass the value down as an option. That one place checks every value and stops with a ConfigError when one is missing or invalid, so no module picks another value of its own.',
    },
  },
  create(context) {
    const [{ readIn }] = /** @type {[{ readIn: string }]} */ (context.options);
    return {
      MemberExpression(node) {
        const what = environmentRead(node);
        if (what) context.report({ node, messageId: 'read', data: { what, readIn } });
      },
      // `const { env } = process`
      VariableDeclarator(node) {
        if (node.id.type !== 'ObjectPattern' || !node.init || !isProcess(node.init)) return;
        for (const property of node.id.properties) {
          if (property.type === 'Property' && !property.computed && property.key.type === 'Identifier' && property.key.name === 'env') {
            context.report({ node: property, messageId: 'read', data: { what: 'process.env', readIn } });
          }
        }
      },
    };
  },
};
