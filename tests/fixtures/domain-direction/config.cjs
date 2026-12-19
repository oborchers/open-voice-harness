const { assertOwnership, domainEntryRules, domainDirectionRules } = require('../../../.dependency-cruiser-domain.cjs');
const owners = require('./ownership.cjs');
const root = 'tests/fixtures/domain-direction/packages/core/src';
assertOwnership(root, owners);
module.exports = {
  forbidden: [
    ...domainEntryRules(owners, root),
    ...domainDirectionRules(owners, root),
    { name: 'no-cycles', from: {}, to: { circular: true } },
    { name: 'resolved-imports', from: {}, to: { couldNotResolve: true } },
  ].map((rule) => ({ severity: 'error', ...rule })),
  options: { tsPreCompilationDeps: true },
};
