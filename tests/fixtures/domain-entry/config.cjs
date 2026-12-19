const { domainEntryRules } = require('../../../.dependency-cruiser-domain.cjs');

module.exports = {
  forbidden: domainEntryRules(['billing', 'conversation'].map((name) => ({ name, folders: [name], files: [] })), 'tests/fixtures/domain-entry/packages/core/src')
    .map((rule) => ({ severity: 'error', ...rule })),
  options: { tsPreCompilationDeps: true },
};
