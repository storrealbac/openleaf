const LOOPBACK = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i;
const ADDRESS = /^(?:https?|wss?):\/\//i;

function leadingText(node) {
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral') return node.quasis[0]?.value.cooked ?? null;
  return null;
}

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
