const { readdirSync } = require('node:fs');
const { join } = require('node:path');

const forbidden = [
  { name: 'no-cycles', from: {}, to: { circular: true } },
  { name: 'resolved-imports', from: {}, to: { couldNotResolve: true } },
];
// Infrastructure directories are not domain entry points.
const coreDomains = readdirSync(join(__dirname, 'packages/core/src'), { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() && !['contracts', 'generated', 'migrations'].includes(entry.name),
  )
  .map((entry) => entry.name);
for (const domain of coreDomains) {
  forbidden.push({
    name: `domain-entry-${domain}`,
    from: { path: '^packages/core/src/', pathNot: `^packages/core/src/(${domain}/|store\\.ts$)` },
    to: { path: `^packages/core/src/${domain}/(?!index\\.ts$)` },
  });
}
const domains = ['core', 'live', 'tools', 'agents', 'server'];
for (const domain of domains) {
  forbidden.push({
    name: `public-${domain}`,
    from: { pathNot: `^packages/${domain}/` },
    to: {
      path: `^packages/${domain}/src/(?!index\\.ts$|contracts/index\\.ts$|contracts/effect-executor\\.ts$)`,
    },
  });
}
for (const domain of ['core', 'live', 'tools', 'agents']) {
  forbidden.push({
    name: `layers-${domain}`,
    from: { path: `^packages/${domain}/` },
    to: { path: `^(apps/|packages/(?!${domain}/|core/src/contracts/))` },
  });
}
for (const layer of ['platform', 'ingress']) {
  forbidden.push({
    name: `server-${layer}`,
    from: { path: `^packages/server/src/${layer}/` },
    to: {
      path: `^(apps/|packages/(?!server/src/${layer}/${layer === 'ingress' ? '|server/src/version\\.ts$' : ''}|core/src/(?:${layer === 'ingress' ? 'index\\.ts$|' : ''}contracts/)))`,
    },
  });
}
forbidden.push(
  {
    name: 'effects-via-gate',
    from: {
      pathNot: '^packages/(core/src/(effect-gate|effect-execution)\\.ts$|tools/src/registry\\.ts$)',
    },
    to: { path: '^packages/core/src/(effect-execution\\.ts$|contracts/effect-executor\\.ts$)' },
  },
  {
    name: 'contracts-independent',
    from: { path: '^packages/core/src/contracts/' },
    to: { pathNot: '^packages/core/src/contracts/' },
  },
  {
    name: 'web-contracts-only',
    from: { path: '^apps/web/' },
    to: { path: '^packages/(?!core/src/contracts/)' },
  },
  {
    name: 'bootstrap-is-root',
    from: { pathNot: '^packages/server/src/(bootstrap/|index\\.ts$)' },
    to: { path: '^packages/server/src/bootstrap/' },
  },
  {
    name: 'runtime-boundary',
    from: { path: '^(packages/(core|live|tools|agents)/|apps/web/)' },
    to: { dependencyTypes: ['core'] },
  },
);
module.exports = {
  forbidden: forbidden.map((rule) => ({ severity: 'error', ...rule })),
  options: {
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
      extensions: ['.ts', '.tsx', '.d.ts', '.js', '.json'],
    },
    tsConfig: { fileName: 'tsconfig.json' },
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|generated/validators)' },
  },
};
