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

module.exports = { domainEntryRules, coreStoreBackrefRule };
