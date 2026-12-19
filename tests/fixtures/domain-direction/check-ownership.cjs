const { assertOwnership } = require('../../../.dependency-cruiser-domain.cjs');
const owners = require('./ownership.cjs');
const mode = process.argv[2];
if (mode === 'overlap') owners.push({ name: 'duplicate', rank: 3, folders: ['low/nested'], files: [] });
console.log(assertOwnership(`tests/fixtures/domain-direction/ownership/${mode}`, owners));
