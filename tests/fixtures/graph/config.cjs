const base = require('../../../.dependency-cruiser.cjs');
const config = JSON.parse(JSON.stringify(base).replaceAll('packages/', 'tests/fixtures/graph/packages/').replaceAll('apps/', 'tests/fixtures/graph/apps/'));
module.exports = config;
