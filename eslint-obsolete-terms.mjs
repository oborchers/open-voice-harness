export const obsoleteTermsRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      term: 'Avoid the obsolete term "{{term}}".',
    },
  },
  create(context) {
    return {
      Program(node) {
        const source = context.sourceCode;
        for (const term of ['legacy', 'compat']) {
          const match = new RegExp(`\\b${term}\\b`, 'i').exec(source.text);
          if (!match) continue;
          const loc = source.getLocFromIndex(match.index);
          context.report({
            node,
            loc,
            messageId: 'term',
            data: { term },
          });
        }
      },
    };
  },
};
