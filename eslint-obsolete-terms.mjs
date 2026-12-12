const allowances = {
  // DR-1242 (Alte API-Route, parallele Agentenschnittstellen und interne Werkzeugaliase im Open Voice Harness entfernen).
  // These names refer to the OpenAI API and its SDK.
  'packages/agents/src/model-messages.ts': { compat: 5 },
  'packages/agents/src/model-provider.ts': { compat: 16 },
  'packages/server/src/platform/model.ts': { compat: 1 },
  // DR-1243 (Alte Browserereignisse und überholte Live-Adaptervarianten aus Bericht und Live-Paket des Open Voice Harness entfernen).
  'packages/server/src/ingress/report-data.ts': { legacy: 1 },
  'packages/server/src/ingress/report.ts': { legacy: 1 },
};

export const obsoleteTermsRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      count: 'Found {{count}} occurrences of "{{term}}"; the allowance is {{allowed}}.',
    },
  },
  create(context) {
    const path = context.filename.slice(context.cwd.length + 1).replaceAll('\\', '/');
    const caps = allowances[path] ?? {};
    return {
      Program(node) {
        const source = context.sourceCode;
        for (const term of ['legacy', 'compat']) {
          const matches = [...source.text.matchAll(new RegExp(term, 'gi'))];
          const allowed = caps[term] ?? 0;
          if (matches.length === allowed) continue;
          const loc = source.getLocFromIndex(matches[allowed]?.index ?? 0);
          context.report({
            node,
            loc,
            messageId: 'count',
            data: { term, count: String(matches.length), allowed: String(allowed) },
          });
        }
      },
    };
  },
};
