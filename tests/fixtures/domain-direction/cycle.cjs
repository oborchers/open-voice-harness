const { domainEntryRules, domainDirectionRules } = require('../../../.dependency-cruiser-domain.cjs');
const owners = [{ name: 'schema', rank: 0, folders: ['migrations'], files: ['schema-helper.ts'] }];
const root = 'tests/fixtures/domain-direction/cycle';
module.exports = {
  forbidden: [
    ...domainEntryRules(owners, root), ...domainDirectionRules(owners, root),
    { name: 'no-cycles', from: {}, to: { circular: true } },
  ].map((rule) => ({ severity: 'error', ...rule })),
  options: { tsPreCompilationDeps: true },
};
