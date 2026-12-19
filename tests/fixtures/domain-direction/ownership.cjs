module.exports = [
  { name: 'low', rank: 1, folders: ['low'], files: ['legacy-low.ts'] },
  { name: 'high', rank: 2, folders: ['high'], files: ['effect-gate.ts'] },
  { name: 'peer', rank: 2, folders: ['peer'], files: [] },
  { name: 'composition', rank: 8, folders: [], files: ['composition.ts'] },
  { name: 'contracts', rank: 0, entry: false, folders: ['contracts'], files: [] },
  { name: 'schema', rank: 0, folders: ['migrations'], files: ['schema-helper.ts'] },
];
