const { kernelIndependentRule } = require('../../../.dependency-cruiser-domain.cjs');
module.exports = {
  forbidden: [{ severity: 'error', ...kernelIndependentRule('tests/fixtures/kernel-independent/packages/core/src') }],
  options: { tsPreCompilationDeps: true },
};
