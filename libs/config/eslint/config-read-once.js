function unwrap(node) {
  let n = node;
  while (n.type === 'ChainExpression' || n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'TSSatisfiesExpression') {
    n = n.expression;
  }
  return n;
}

function propertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') return node.property.value;
  return null;
}

function isProcess(node) {
  const n = unwrap(node);
  if (n.type === 'Identifier') return n.name === 'process';
  if (n.type !== 'MemberExpression') return false;
  const object = unwrap(n.object);
  return propertyName(n) === 'process' && object.type === 'Identifier' && ['globalThis', 'window', 'self'].includes(object.name);
}

export function environmentRead(node) {
  if (propertyName(node) !== 'env') return null;
  const object = unwrap(node.object);
  if (object.type === 'MetaProperty' && object.meta.name === 'import' && object.property.name === 'meta') return 'import.meta.env';
  if (isProcess(object)) return 'process.env';
  return null;
}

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
    const [{ readIn }] = (context.options);
    return {
      MemberExpression(node) {
        const what = environmentRead(node);
        if (what) context.report({ node, messageId: 'read', data: { what, readIn } });
      },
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
