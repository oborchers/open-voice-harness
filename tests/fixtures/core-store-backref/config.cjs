const { coreStoreBackrefRule } = require('../../../.dependency-cruiser-domain.cjs');

module.exports = {
  forbidden: [{
    severity: 'error',
    ...coreStoreBackrefRule('tests/fixtures/core-store-backref/packages/core/src'),
  }],
  options: { tsPreCompilationDeps: true },
};
