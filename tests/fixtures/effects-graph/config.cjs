const base = require('../../../.dependency-cruiser.cjs');
module.exports = JSON.parse(JSON.stringify(base).replaceAll('packages/', 'tests/fixtures/effects-graph/packages/').replaceAll('apps/', 'tests/fixtures/effects-graph/apps/'));
