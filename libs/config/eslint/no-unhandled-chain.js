function unwrap(node) {
  return node.type === 'ChainExpression' ? node.expression : node;
}

function methodName(node) {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return null;
  const { property, computed } = node.callee;
  if (!computed && property.type === 'Identifier') return property.name;
  if (computed && property.type === 'Literal' && typeof property.value === 'string') return property.value;
  return null;
}

function chainHandles(call) {
  let node = call;
  for (;;) {
    node = unwrap(node);
    const name = methodName(node);
    if (name === null) return false;
    if (name === 'catch') return true;
    if (name === 'then' && node.arguments.length >= 2) return true;
    node = node.callee.object;
  }
}

export const noUnhandledChainRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require a rejection handler on a promise chain whose result is discarded.' },
    schema: [],
    messages: {
      unhandled:
        'This `.{{name}}(...)` chain is discarded and has no rejection handler, so a failure becomes an unhandled rejection. Add `.catch(...)` (or a second argument to `.then`) that reports the error the way the code around it does.',
    },
  },
  create(context) {
    function check(expression) {
      const node = unwrap(expression);
      const name = methodName(node);
      if (name !== 'then' && name !== 'finally') return;
      if (chainHandles(node)) return;
      context.report({ node, messageId: 'unhandled', data: { name } });
    }

    return {
      'UnaryExpression[operator="void"]'(node) {
        check(node.argument);
      },
      ExpressionStatement(statement) {
        check(statement.expression);
      },
    };
  },
};
