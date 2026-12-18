function domainEntryRules(domains, root = 'packages/core/src') {
  return domains.map((domain) => ({
    name: `domain-entry-${domain}`,
    from: { path: `^${root}/`, pathNot: `^${root}/(${domain}/|store\\.ts$)` },
    to: { path: `^${root}/${domain}/(?!index\\.ts$)` },
  }));
}

function coreStoreBackrefRule(root = 'packages/core/src') {
  return {
    name: 'core-store-backref',
    from: { path: `^${root}/`, pathNot: `^${root}/index\\.ts$` },
    to: { path: `^${root}/store\\.ts$` },
  };
}

// These flat files are kernel infrastructure until their later directory move.
const kernelFiles = [
  'backend-contracts',
  'envelope',
  'event-scope',
  'event-versions',
  'json',
  'kernel-errors',
  'sqlite-schema',
  'validation',
];
function kernelIndependentRule(root = 'packages/core/src') {
  const kernel = `^${root}/(kernel/|(${kernelFiles.join('|')})\\.ts$)`;
  return {
    name: 'kernel-independent',
    from: { path: kernel },
    to: {
      pathNot: `^${root}/(kernel/|contracts/|generated/|migrations/|(${kernelFiles.join('|')})\\.ts$)`,
    },
  };
}

module.exports = { domainEntryRules, coreStoreBackrefRule, kernelIndependentRule };
