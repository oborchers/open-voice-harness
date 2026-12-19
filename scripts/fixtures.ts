import { assertGuaranteeClaim } from '../tests/conformance/guarantees';
import type { EffectEvidence } from '../tests/conformance/guarantees';
import { artifact } from './artifacts';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { oasdiffExceptions } from './contract-policy';
import { parseAudioControl, parseConfig } from '@ovh/core';
import {
  neutrality,
  unitIsolation,
  browserBoundary,
  liveProviderNeutrality,
  scanLiveProviderNeutrality,
} from './policy';
import { licenseAllowed, highAdvisory } from './supply';
import { coverageFailures } from './coverage';
import type { CoverageRow } from './coverage';
import { rejects, rejectsRule } from './run';
import { corePortFixtures } from './check-core-ports';
import { coreStoreBackrefFixtures } from './core-store-backref-fixtures';
import { kernelIndependentFixtures } from './kernel-independent-fixtures';
import { domainDirectionFixtures } from './domain-direction-fixtures';
import { tableOwnershipFixtures } from './table-ownership-fixtures';
import { domainEntryFixtures } from './domain-entry-fixtures';
import { sizeRatchetFixtures } from './size-ratchet-fixtures';

const base = 'tests/fixtures/';
const text = (path: string) => Bun.file(base + path).text();
const lint = new ESLint();
const shape: Record<string, string> = {
  file: 'max-lines',
  function: 'max-lines-per-function',
  complexity: 'complexity',
  depth: 'max-depth',
  parameters: 'max-params',
  runtime: 'no-restricted-imports',
  spoken: 'ovh/speech',
  'envelope-cast': 'ovh/speech',
  'task-text-cast': 'ovh/speech',
  'effect-permit-cast': 'ovh/speech',
  platform: 'platform/boundary',
  sdk: 'no-restricted-imports',
  'obsolete-terms': 'ovh/obsolete-terms',
};
function rejected(condition: boolean, name: string) {
  if (!condition) throw new Error(`Guardrail did not reject ${name}`);
}
export async function fixtures(): Promise<number> {
  let count =
    (await contractFixtures()) +
    (await sizeRatchetFixtures()) +
    domainEntryFixtures() +
    tableOwnershipFixtures() +
    domainDirectionFixtures() +
    kernelIndependentFixtures() +
    coreStoreBackrefFixtures() +
    corePortFixtures();
  for (const [fixture, rule] of Object.entries(shape)) {
    const [result] = await lint.lintText(await text(`shape/${fixture}.txt`), {
      filePath: 'packages/core/src/store.ts',
    });
    rejected(
      result?.messages.some((message) => message.ruleId === rule && message.severity === 2) ??
        false,
      fixture,
    );
    count++;
  }
  const [effectCast] = await lint.lintText(await text('shape/effect-permit-cast.txt'), {
    filePath: 'packages/core/src/store.ts',
  });
  rejected(
    effectCast?.messages.filter((message) => message.ruleId === 'ovh/speech').length === 4,
    'all effect permit casts',
  );
  count++;
  const [platform] = await lint.lintText(await text('shape/platform.txt'), {
    filePath: 'packages/core/src/store.ts',
  });
  rejected(
    platform?.messages.filter((message) => message.ruleId === 'platform/boundary').length === 16,
    'all platform constructs',
  );
  count++;
  const [growth] = await lint.lintText(await text('shape/platform-growth.txt'), {
    filePath: 'packages/core/src/settings/config.ts',
  });
  rejected(
    growth?.messages.some((message) => message.ruleId === 'platform/boundary') ?? false,
    'platform allowlist growth',
  );
  count++;
  const [httpRoute] = await lint.lintText("export const route = '/v1/x';", {
    filePath: 'packages/core/src/store.ts',
  });
  rejected(
    !httpRoute?.messages.some((message) => message.ruleId === 'platform/boundary'),
    'HTTP route must remain permitted',
  );
  count++;
  for (const [fixture, error] of [
    ['platform-allowlist-growth.mjs', 'must not grow'],
    ['platform-allowlist-stale.mjs', 'Stale platform allowlist entries'],
    ['platform-allowlist-count.mjs', 'Platform allowlist count drift'],
  ]) {
    rejects(['bun', base + fixture!], error!);
    count++;
  }
  let unsupportedGuarantee = false;
  const guarantee = (await Bun.file(base + 'backend-guarantee.json').json()) as {
    guarantee: 'gated';
    evidence: EffectEvidence;
  };
  try {
    assertGuaranteeClaim(guarantee.guarantee, guarantee.evidence);
  } catch {
    unsupportedGuarantee = true;
  }
  rejected(unsupportedGuarantee, 'backend-guarantee.json');
  count++;
  const advisory = new ESLint({
    overrideConfig: {
      rules: { 'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }] },
    },
  });
  const [warning] = await advisory.lintText(await text('shape/warning.txt'), {
    filePath: 'packages/core/src/store.ts',
  });
  rejected(
    warning?.messages.some((message) => message.ruleId === 'max-lines' && message.severity === 1) ??
      false,
    '400-line warning',
  );
  count++;
  const typed = new ESLint({
    ignore: false,
    overrideConfig: {
      ignores: ['!tests/fixtures/unsafe.ts'],
      languageOptions: {
        parserOptions: { projectService: false, project: 'tests/fixtures/tsconfig.json' },
      },
    },
  });
  const [unsafe] = await typed.lintFiles([base + 'unsafe.ts']);
  for (const rule of [
    '@typescript-eslint/no-explicit-any',
    '@typescript-eslint/no-unsafe-assignment',
    '@typescript-eslint/no-floating-promises',
  ]) {
    rejected(unsafe?.messages.some((message) => message.ruleId === rule) ?? false, rule);
    count++;
  }
  const compilerFixtures: Record<string, number> = {
    'ids.ts': 2322,
    'strict-null.ts': 2322,
    'indexed.ts': 2322,
    'exact-optional.ts': 2375,
    'implicit-any.ts': 7006,
    'override.ts': 4114,
    'unused.ts': 6133,
    'fallthrough.ts': 7029,
    'envelope.ts': 2345,
    'task-text-submit.ts': 2345,
    'task-text-profile.ts': 2322,
    'effect-executor.ts': 2345,
  };
  const config = ts.readConfigFile('tsconfig.json', (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
  const program = ts.createProgram(
    Object.keys(compilerFixtures).map((path) => base + path),
    parsed.options,
  );
  const diagnostics = ts.getPreEmitDiagnostics(program);
  for (const [file, code] of Object.entries(compilerFixtures)) {
    rejected(
      diagnostics.some((d) => d.file?.fileName.endsWith('/' + file) && d.code === code),
      file,
    );
    count++;
  }
  count += await liveProviderFixtures();
  rejected(neutrality('fixture', await text('neutrality.txt')).length > 0, 'neutrality');
  count++;
  rejected(unitIsolation('fixture', await text('escape.txt')).length > 0, 'unit escape');
  count++;
  const license = (await Bun.file(base + 'license.json').json()) as { license: string };
  rejected(!licenseAllowed(license.license), 'license');
  count++;
  rejected(
    highAdvisory((await Bun.file(base + 'advisory.json').json()) as { severity: string }[]),
    'advisory',
  );
  count++;
  rejected(
    coverageFailures((await Bun.file(base + 'coverage.json').json()) as CoverageRow[]).length > 0,
    'coverage',
  );
  count++;
  rejected(
    browserBoundary((await Bun.file(base + 'browser.json').json()) as string[]).length > 0,
    'browser bundle',
  );
  count++;
  let stale = false;
  try {
    await artifact(base + 'stale.txt', 'canonical', true);
  } catch {
    stale = true;
  }
  rejected(stale, 'generated drift');
  count++;
  let invalid = false;
  try {
    parseConfig(await Bun.file(base + 'config.json').json());
  } catch {
    invalid = true;
  }
  rejected(invalid, 'wire schema');
  count++;
  for (const fixture of [
    'inline-profile-secret.json',
    'inline-credential-secret.json',
    'profile-env-secret.json',
    'summary-env-secret.json',
  ]) {
    let rejectedSecret = false;
    try {
      parseConfig(await Bun.file(base + fixture).json());
    } catch {
      rejectedSecret = true;
    }
    rejected(rejectedSecret, fixture);
    count++;
  }
  rejects(
    ['bun', 'test', '--preload', './tests/unit/preload.ts', base + 'network.test.ts'],
    'Network access is forbidden',
  );
  count++;
  for (const rule of [
    'layers-core',
    'public-core',
    'web-contracts-only',
    'no-cycles',
    'contracts-independent',
  ])
    rejectsRule(
      [
        'bun',
        '--bun',
        'node_modules/.bin/depcruise',
        base + 'graph/packages',
        base + 'graph/apps',
        '--config',
        base + 'graph/config.cjs',
        '--output-type',
        'err',
      ],
      rule,
    );
  count += 5;
  const graphCommand = [
    'bun',
    '--bun',
    'node_modules/.bin/depcruise',
    '--config',
    base + 'effects-graph/config.cjs',
    '--output-type',
    'err',
  ];
  rejectsRule([...graphCommand, base + 'effects-graph/packages'], 'effects-via-gate');
  count++;
  const allowedGate = Bun.spawnSync(
    [...graphCommand, base + 'effects-graph/packages/core/src/tool-call/effect-gate.ts'],
    { stdout: 'pipe', stderr: 'pipe' },
  );
  rejected(allowedGate.exitCode === 0, 'gate must retain access to its executor');
  count++;
  rejects(
    [
      'gitleaks',
      'dir',
      base + 'secrets',
      '--no-banner',
      '--redact',
      '--config',
      base + 'secrets/config.toml',
    ],
    'leaks found',
  );
  count++;
  rejects(
    [
      'oasdiff',
      'breaking',
      base + 'openapi-base.json',
      base + 'openapi-broken.json',
      '--fail-on',
      'ERR',
      '--allow-external-refs=false',
    ],
    'api-path-removed',
  );
  count++;
  rejects(
    [
      'oasdiff',
      'breaking',
      base + 'openapi-auth-base.json',
      base + 'openapi-auth-broken.json',
      '--fail-on',
      'ERR',
      '--allow-external-refs=false',
    ],
    'response-property-became-not-enum',
  );
  count++;
  rejects(
    ['bun', 'install', '--frozen-lockfile', '--ignore-scripts', '--cwd', base + 'frozen'],
    'lockfile',
  );
  count++;
  rejects(
    ['bun', '--bun', 'node_modules/.bin/knip', '--directory', base + 'deadcode'],
    'Unused files',
  );
  count++;
  const format = Bun.spawnSync(
    ['bun', '--bun', 'node_modules/.bin/prettier', '--check', '--parser', 'typescript'],
    { stdin: new TextEncoder().encode(await text('format.txt')), stdout: 'pipe', stderr: 'pipe' },
  );
  rejected(format.exitCode !== 0, 'formatting');
  count++;
  return count;
}
async function contractFixtures(): Promise<number> {
  const [compound] = await lint.lintText('export const compatibility = "OpenAI-compatible";', {
    filePath: 'packages/server/src/platform/model.ts',
  });
  if (!compound || compound.messages.some((message) => message.ruleId === 'ovh/obsolete-terms'))
    throw new Error('Compound words must pass the obsolete terms rule');
  const invalidCases = [
    [
      'clear-without-reason.json',
      (source: string) => parseAudioControl(JSON.parse(source)),
      'Invalid audio control',
    ],
    ...[
      ['oasdiff-no-ticket.txt', 'expected ticket ID'],
      ['oasdiff-no-expiry.txt', 'expected ticket ID'],
      ['oasdiff-invalid-expiry.txt', 'invalid expiry date'],
      ['oasdiff-expired.txt', 'expired'],
    ].map(
      ([path, error]) =>
        [path, (source: string) => oasdiffExceptions(source, '2026-12-12'), error] as const,
    ),
  ] as const;
  for (const [path, validate, error] of invalidCases) {
    const input = await text(path!);
    let failed = false;
    try {
      validate(input);
    } catch (issue) {
      failed = issue instanceof Error && issue.message.includes(error!);
    }
    rejected(failed, path!);
  }
  const message = 'GET /v1/test API path removed without deprecation';
  if (oasdiffExceptions(`DR-9999 2026-12-12 ${message}\n`, '2026-12-12') !== message + '\n')
    throw new Error('Active oasdiff exception must retain the exact message');
  return invalidCases.length;
}
if (import.meta.main) console.log(`${await fixtures()} invalid guardrail fixtures rejected`);

async function liveProviderFixtures(): Promise<number> {
  const fixtures = [
    ['core-leak.txt', 'packages/core/src/example.ts', ['event session.usage.updated']],
    ['browser-host.txt', 'apps/web/ui/example.tsx', ['host generativelanguage.googleapis.com']],
    ['schema-adapter.json', 'schemas/openapi.json', ['adapter ID gpt-live', 'model gemini-4-live']],
    ['cli-bare-host.txt', 'apps/cli/example.ts', ['host api.openai.com']],
    ['core-leak.txt', 'packages/tools/src/example.ts', ['event session.usage.updated']],
    ['provider-identity.txt', 'packages/agents/src/model.ts', ['identity openai']],
    ['provider-sdk.txt', 'packages/agents/src/model.ts', ['SDK @ai-sdk/anthropic']],
    ['provider-sdk-package.json', 'packages/agents/package.json', ['SDK @ai-sdk/anthropic']],
    [
      'provider-setting.txt',
      'packages/server/src/bootstrap/adapter-profile.ts',
      ['option responsesModel'],
    ],
    ['provider-endpoint.txt', 'packages/server/src/platform/model.ts', ['host api.tavily.com']],
    ['provider-identity.txt', 'packages/live/src/model.ts', []],
    ['provider-setting.txt', 'packages/server/src/bootstrap/live-registry.ts', []],
    [
      'provider-setting.txt',
      'packages/server/src/bootstrap/other-live-registry.ts',
      ['option responsesModel'],
    ],
    ['provider-scoped-schema.json', 'schemas/runtime.json', ['option responsesModel']],
    ['harness-events.txt', 'packages/server/src/ingress/example.ts', []],
  ] as const;
  for (const [fixture, path, expected] of fixtures) {
    const errors = liveProviderNeutrality(path, await text('live-guardrails/' + fixture));
    rejected(
      errors.length === expected.length &&
        expected.every((term) => errors.some((error) => error.endsWith(term))),
      fixture,
    );
  }
  scanLiveProviderNeutrality([
    'apps/cli/node_modules/example/index.js',
    'packages/tools/dist/index.js',
  ]);
  return fixtures.length;
}
