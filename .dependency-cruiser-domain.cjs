function domainEntryRules(domains, root = 'packages/core/src') {
  return domains.map((domain) => ({
    name: `domain-entry-${domain}`,
    from: { path: `^${root}/`, pathNot: `^${root}/(${domain}/|store\\.ts$)` },
    to: { path: `^${root}/${domain}/(?!index\\.ts$)` },
  }));
}

module.exports = { domainEntryRules };
