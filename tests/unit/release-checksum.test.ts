/** What a call or a flow runs is in the checksum of its results, or is left out for a reason. */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { setupDefaults } from '../../scripts/release-checksum';
import {
  adapterFiles,
  commonFiles,
  connectionFiles,
  controlFiles,
  flowFiles,
} from '../../scripts/release-files';
import { coreFlows } from '../live/tool-choice/flows';
import { newSetup } from '../live/tool-choice/new-setup';
import { providerIds } from '../live/tool-choice/providers';

const root = join(import.meta.dir, '../..');
const watched = /^(?:packages\/server\/src\/ingress|apps\/web\/platform)\//;

/** Reached from a call, and no recorded result depends on them. */
const leftOut = {
  'only signals the working sound, which neither the model nor the call waits for': [
    'packages/server/src/ingress/work-signal.ts',
  ],
  'only records what happened': [
    'apps/web/platform/browser-diagnostics.ts',
    'apps/web/platform/diagnostic-ports.ts',
    'apps/web/platform/hearing-capture.ts',
    'apps/web/platform/media-log.ts',
    'packages/server/src/ingress/hearing-capture.ts',
  ],
  'the HTTP client of the app, of which a call uses the error type': [
    'apps/web/platform/api-canvas.ts',
    'apps/web/platform/api-conversations.ts',
    'apps/web/platform/api-http.ts',
    'apps/web/platform/api-settings.ts',
    'apps/web/platform/api.ts',
    'apps/web/platform/history-read.ts',
    'apps/web/platform/inbox-api.ts',
  ],
  'addresses of pages': ['apps/web/platform/paths.ts'],
  'settings routes, agent jobs and the MCP protocol of other clients': [
    'packages/server/src/ingress/capabilities.ts',
    'packages/server/src/ingress/mcp-task.ts',
    'packages/server/src/ingress/request-json.ts',
  ],
  'writes summaries with a text model, which has its own probe': [
    'packages/server/src/ingress/conversation-summary.ts',
  ],
};

const live = (...names: string[]) => names.map((name) => `packages/live/src/${name}.ts`);

/** Code of the live package and around it that counts for no provider. */
const noAdapter = {
  'lists of models and voices, setup texts and the registry, whose values are in the defaults':
    live(
      'adapter-descriptors',
      'background-models',
      'gemini-models',
      'gpt-voices',
      'model-capabilities',
      'model-catalogs',
      'model-connection-settings',
      'registry',
      'responses-models',
      'search-choices',
      'voice-catalog',
    ),
  'prices and billing, which change no conversation': live('adapter-billing', 'model-pricing'),
  'the offline test adapter': live('fake-live'),
  'text models, titles and summaries, which have their own probes': [
    ...live('model-files', 'model-messages', 'model-provider', 'model-usage', 'summary'),
    'packages/live/src/generated/summary.ts',
  ],
  'no probed flow runs a web search or a coding agent': live('agent-launch', 'web-search'),
  'only names the parts of the package': live('index'),
  'only names lines of earlier releases for the rewrite, which a new setup has none of':
    live('previous-release'),
  'only words failure reports and hides secrets in them': [
    'packages/core/src/contracts/diagnostic-text.ts',
    'packages/server/src/platform/diagnostic-secrets.ts',
  ],
};

/** Run by the probe, and no hit depends on them. */
const noFlow = {
  'only a run against the replacement provider uses them, and it is never recorded': [
    'tests/fixtures/gemini-page.ts',
    'tests/fixtures/rtc-provider.ts',
    'tests/fixtures/voice-offer.ts',
    'tests/integration/gemini-peer.ts',
    'tests/integration/live-tool-helper.ts',
    'tests/live/tool-choice/replacement.ts',
    'tests/live/tool-choice/replacement-months.ts',
  ],
  'only counts the money': [
    'packages/core/src/usage/evidence.ts',
    'tests/live/tool-choice/budget.ts',
    'tests/live/tool-choice/cost-bound.ts',
    'tests/live/tool-choice/ledger.ts',
  ],
  'only holds the keys of the providers or reads them from the environment': [
    'packages/server/src/platform/runtime.ts',
    'tests/live/tool-choice/keys.ts',
  ],
  'prints the tables and decides nothing': ['tests/live/tool-choice/report.ts'],
  'keeps the browser of a run silent and changes nothing that is measured': [
    'tests/browser/engines.ts',
  ],
  'the release check itself, which judges the runs and makes none': [
    'scripts/environment.ts',
    'scripts/release-checksum.ts',
    'scripts/release-gate.ts',
    'scripts/release-results.ts',
    'scripts/release-rule.ts',
  ],
};

const transpiler = new Bun.Transpiler({ loader: 'ts', trimUnusedImports: true });
/** The imports that remain at run time, so none that only names a type. */
const allImports = (source: string) => transpiler.scanImports(source).map(({ path }) => path);
const imports = (source: string) => allImports(source).filter((path) => path.startsWith('.'));

const matches = (pattern: string) =>
  [...new Bun.Glob(pattern).scanSync({ cwd: root })].map((path) => path.replaceAll('\\', '/'));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const source = /\.[jt]sx?$/;

function imported(file: string): string[] {
  const folder = join(root, dirname(file));
  return imports(read(file)).map((path) =>
    relative(root, Bun.resolveSync(path, folder)).replaceAll('\\', '/'),
  );
}

/** `from` and what it imports, through the files that `follow` names. */
function reached(from: string[], follow: (file: string) => boolean = () => true): Set<string> {
  const files = new Set(from);
  // A set also visits what is added while it is walked.
  for (const file of files)
    if (source.test(file) && follow(file)) for (const path of imported(file)) files.add(path);
  return files;
}

/** The files of the contracts that define what `file` takes from them at run time. */
function contracts(file: string): string[] {
  const folder = 'packages/core/src/contracts';
  const exports = new Map(
    [...read(`${folder}/index.ts`).matchAll(/^export \{([^}]+)\} from '\.\/([\w-]+)';/gm)].flatMap(
      ([, names, from]) =>
        names!.split(',').map((name) => [name.trim(), `${folder}/${from}.ts`] as const),
    ),
  );
  return [...read(file).matchAll(/^import \{([^}]+)\} from '@ovh\/core\/contracts';/gm)].flatMap(
    ([, names]) =>
      names!
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
        .map((name) => {
          const from = exports.get(name);
          if (!from) throw new Error(`${file}: cannot tell where ${name} is defined`);
          return from;
        }),
  );
}

const flat = (lists: object) => (Object.values(lists) as string[][]).flat();
const listed = (patterns: string[]) => new Set(patterns.flatMap(matches));
const product = [
  ...flat(commonFiles),
  ...connectionFiles,
  ...flat(adapterFiles),
  ...flat(flowFiles),
];

test('an import that only names a type does not count', () => {
  const code = `import type { A } from './a';
    import { B } from './b';
    import { c } from './c';
    export type { D } from './d';
    export { e } from './e';
    export const f: B = c(() => import('./g'));`;
  expect(imports(code)).toEqual(['./c', './e', './g']);
});

test('every server ingress and web platform file that a call runs is listed or left out', () => {
  const known = listed(product);
  const run = reached([...commonFiles.call, ...connectionFiles].flatMap(matches));
  const unlisted = [...run].filter((file) => watched.test(file) && !known.has(file));
  // A new file goes into scripts/release-files.ts if it can change what happens in a call.
  expect(unlisted.sort()).toEqual(flat(leftOut).sort());
});

test('every file of the live adapters counts for a provider or is left out', () => {
  const adapters = listed(flat(adapterFiles));
  const open = matches('packages/live/src/**/*.{ts,js}').filter((file) => !adapters.has(file));
  const expected = flat(noAdapter).filter((file) => file.startsWith('packages/live/'));
  // A new file goes into scripts/release-files.ts, or here with its reason.
  expect(open.sort()).toEqual(expected.sort());
});

test('each provider lists all that its adapter runs', () => {
  const without = new Set(flat(noAdapter));
  const used = new Set<string>();
  for (const provider of providerIds) {
    const own = listed(adapterFiles[provider]);
    const run = reached([...own], (file) => own.has(file));
    for (const file of own) for (const contract of contracts(file)) run.add(contract);
    const missing = [...run].filter((file) => !own.has(file));
    for (const file of missing) used.add(file);
    expect(missing.filter((file) => !without.has(file))).toEqual([]);
  }
  // A reason for a file that no adapter reaches any more is out of date.
  const outside = [...used].filter((file) => !file.startsWith('packages/live/'));
  expect(outside.filter((file) => !without.has(file))).toEqual([]);
});

test('neither provider counts the adapter of the other one', () => {
  const names = (provider: (typeof providerIds)[number]) =>
    [...listed(adapterFiles[provider])].filter((file) => file.startsWith('packages/live/src/'));
  const gpt = /\/(?:gpt-(?!injection)[\w-]+|webrtc[\w-]*|responses)\.ts$/;
  expect(names('gemini-live').filter((file) => gpt.test(file))).toEqual([]);
  // The instruction budget of both providers counts the tool declarations of Gemini.
  expect(names('gpt-live').filter((file) => /\/gemini-(?!tools|models)/.test(file))).toEqual([]);
});

test('each probed flow lists all the probe code that it runs', () => {
  const probed = coreFlows.filter(({ probe }) => probe).map(({ id }) => id);
  expect(Object.keys(flowFiles).sort()).toEqual([...probed].sort());
  const elsewhere = listed([...flat(commonFiles), ...connectionFiles, ...flat(adapterFiles)]);
  const without = new Set(flat(noFlow));
  const control = new Set<string>(controlFiles);
  for (const flow of probed) {
    const own = listed(flowFiles[flow]!);
    // The files that start every flow import every flow, so their imports are checked below.
    const run = reached([...own], (file) => own.has(file) && !control.has(file));
    const missing = [...run].filter(
      (file) => !own.has(file) && !elsewhere.has(file) && !without.has(file),
    );
    expect({ flow, missing }).toEqual({ flow, missing: [] });
  }
  const somewhere = listed(flat(flowFiles));
  const started = controlFiles.flatMap(imported);
  expect(
    started.filter((file) => !somewhere.has(file) && !elsewhere.has(file) && !without.has(file)),
  ).toEqual([]);
});

test('the defaults hold the model and the settings of a new setup', () => {
  for (const provider of providerIds) {
    const { model, settings } = newSetup(provider);
    const defaults = setupDefaults(provider);
    expect(defaults.settings).toMatchObject({ model, ...settings });
    expect(defaults.resolved).toMatchObject({ connection: { model } });
  }
});
