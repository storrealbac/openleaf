// ESLint rule `openleaf/no-unhandled-chain`: a promise chain whose result nobody keeps must
// handle its own rejection.
//
// Reported: a chain ending in `.then(onFulfilled)` or `.finally(...)` that is a statement of its
// own or the operand of `void`, when no link of the chain is a `.catch(...)` or a
// `.then(onFulfilled, onRejected)`. Such a chain turns any failure into an unhandled rejection
// (fe4b52b: a failure reading the project escaped a `.finally` chain).
//
// Not reported: a chain that is returned, awaited, assigned or passed on (its holder handles it),
// and a bare `void asyncCall();` (the code base uses it on purpose; seeing whether it can reject
// needs type information, and this rule uses none).

/** @param {import('estree').Node} node */
function unwrap(node) {
  return node.type === 'ChainExpression' ? node.expression : node;
}

/** @param {import('estree').Node} node */
function methodName(node) {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression') return null;
  const { property, computed } = node.callee;
  if (!computed && property.type === 'Identifier') return property.name;
  if (computed && property.type === 'Literal' && typeof property.value === 'string') return property.value;
  return null;
}

/** True when some link of the chain ending at `call` handles a rejection. */
function chainHandles(call) {
  /** @type {import('estree').Node} */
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

/** @type {import('eslint').Rule.RuleModule} */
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
    /** @param {import('estree').Node} expression */
    function check(expression) {
      const node = unwrap(expression);
      const name = methodName(node);
      if (name !== 'then' && name !== 'finally') return;
      if (chainHandles(node)) return;
      context.report({ node, messageId: 'unhandled', data: { name } });
    }

    return {
      // `void` anywhere discards the chain, also in an arrow's body (`() => void p.then(...)`).
      'UnaryExpression[operator="void"]'(node) {
        check(node.argument);
      },
      ExpressionStatement(statement) {
        check(statement.expression);
      },
    };
  },
};
