const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { coreOwnership } = require('./.dependency-cruiser-ownership.cjs');

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function ownershipPath(owner, root) {
  return `^${escape(root)}/(?:${[
    ...owner.folders.map((folder) => `${escape(folder)}/`),
    ...owner.files.map((file) => `${escape(file)}$`),
  ].join('|')})`;
}

// Check the filesystem, not just reachable imports. Declaration and generated
// files count too, and an unknown directory fails even when it is empty.
function assertOwnership(root = 'packages/core/src', owners = coreOwnership) {
  let count = 0;
  function visit(relative = '') {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      const matches = owners.filter(
        (owner) =>
          owner.files.includes(path) ||
          owner.folders.some((folder) => path === folder || path.startsWith(`${folder}/`)),
      );
      if (matches.length !== 1)
        throw new Error(`core ownership: ${path} has ${matches.length} assignments (expected 1)`);
      if (entry.isDirectory()) visit(path);
      else count++;
    }
  }
  visit();
  return count;
}

function domainEntryRules(owners = coreOwnership, root = 'packages/core/src') {
  return owners
    .filter((owner) => owner.entry !== false)
    .flatMap((owner) =>
      owner.folders.map((folder) => ({
        name: `domain-entry-${owner.name}`,
        from: {
          path: `^${escape(root)}/`,
          pathNot: [ownershipPath(owner, root), `^${escape(root)}/store\\.ts$`],
        },
        to: { path: `^${escape(root)}/${escape(folder)}/(?!index\\.ts$)` },
      })),
    );
}

function domainDirectionRules(owners = coreOwnership, root = 'packages/core/src') {
  return owners.flatMap((owner) => {
    // Rank-zero infrastructure roles collaborate with each other. Their stricter
    // existing contracts/kernel rules still apply. Domain peers stay independent.
    const forbidden = owners.filter(
      (other) =>
        other !== owner && other.rank >= owner.rank && (owner.rank !== 0 || other.rank !== 0),
    );
    return forbidden.length
      ? [
          {
            name: `domain-direction-${owner.name}`,
            from: { path: ownershipPath(owner, root) },
            to: { path: forbidden.map((other) => ownershipPath(other, root)) },
          },
        ]
      : [];
  });
}

function coreStoreBackrefRule(root = 'packages/core/src') {
  return {
    name: 'core-store-backref',
    from: { path: `^${root}/`, pathNot: `^${root}/index\\.ts$` },
    to: { path: `^${root}/store\\.ts$` },
  };
}

function kernelIndependentRule(root = 'packages/core/src') {
  const owner = coreOwnership.find((owner) => owner.name === 'kernel');
  // The retained schema helper is not a new direct kernel dependency.
  const allowed = coreOwnership
    .filter((owner) => ['kernel', 'contracts', 'generated', 'schema'].includes(owner.name))
    .map((owner) =>
      ownershipPath({ ...owner, files: owner.name === 'schema' ? [] : owner.files }, root),
    );
  return {
    name: 'kernel-independent',
    from: { path: ownershipPath(owner, root) },
    to: { pathNot: allowed },
  };
}

module.exports = {
  assertOwnership,
  domainEntryRules,
  domainDirectionRules,
  coreStoreBackrefRule,
  kernelIndependentRule,
};
