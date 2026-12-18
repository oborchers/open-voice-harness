const { domainEntryRules } = require('../../../scripts/domain-entry-rules.cjs');

module.exports = {
  forbidden: domainEntryRules(['billing', 'conversation'], 'tests/fixtures/domain-entry/packages/core/src')
    .map((rule) => ({ severity: 'error', ...rule })),
  options: { tsPreCompilationDeps: true },
};
