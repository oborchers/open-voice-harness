const base = require('../../../.dependency-cruiser.cjs');
module.exports = JSON.parse(JSON.stringify(base).replaceAll('packages/', 'tests/fixtures/domain-entry/packages/').replaceAll('apps/', 'tests/fixtures/domain-entry/apps/'));
