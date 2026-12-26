import { privatePatterns, trackedNeutrality } from './neutrality';
import ts from 'typescript';
import vocabulary from './live-provider-vocabulary.json';
import { geminiProviderKeys, gptProviderEvents, liveAdapterDefinitions } from '@ovh/live';
import { readFileSync } from 'node:fs';

const liveDescriptors = liveAdapterDefinitions().map(({ descriptor }) => descriptor);
const liveIds = new Set([...vocabulary.adapterIds, ...liveDescriptors.map(({ id }) => id)]);
const liveModels = new Set([
  ...vocabulary.modelNames,
  ...liveDescriptors.flatMap(({ settings }) =>
    settings
      .filter(({ key }) => key === 'model')
      .flatMap(({ options }) => options?.map(({ value }) => value) ?? []),
  ),
]);
const liveEvents = new Set<string>([
  ...Object.values(gptProviderEvents),
  ...Object.values(geminiProviderKeys),
]);

function providerPath(path: string): boolean {
  return (
    path.startsWith('packages/live/') || path === 'packages/server/src/bootstrap/live-registry.ts'
  );
}

// The update check reads the official release for this distribution and links its notes.
// A database below the schema baseline is sent to the installer of the release that upgrades it.
const projectReleases = [
  'https://api.github.com/repos/oborchers/open-voice-harness/releases/latest',
  'https://github.com/oborchers/open-voice-harness/releases/tag/v',
  'https://github.com/oborchers/open-voice-harness/releases/download/v0.14.0/ovh-installer.sh',
];

function isProjectRelease(path: string, text: string, index: number): boolean {
  const quote = text[index - 1];
  return (
    path === 'packages/server/src/platform/release-settings.ts' &&
    (quote === "'" || quote === '"') &&
    projectReleases.some((url) => text.startsWith(`${url}${quote}`, index))
  );
}

export function neutrality(path: string, text: string, config = privatePatterns()): string[] {
  const errors: string[] = [];
  errors.push(...trackedNeutrality(path, text, config));
  if (/(?:\/Users\/|\/home\/)[a-z]/i.test(text)) errors.push(`${path}: personal home path`);
  for (const match of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    const host = match[1];
    if (
      host &&
      !/^(localhost|127\.0\.0\.1|example\.(org|com|net)|json-schema\.org)$/.test(host) &&
      !(providerPath(path) && vocabulary.hosts.includes(host)) &&
      !isProjectRelease(path, text, match.index)
    )
      errors.push(`${path}: non-neutral host ${host}`);
  }
  return errors;
}
/** Test files cannot bypass the socket guard with subprocesses or alternative imports. */
export function unitIsolation(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isStringLiteral(node) &&
      /^(bun|(?:node:)?(?:child_process|cluster|worker_threads|vm|ffi))$/.test(node.text)
    )
      errors.push(`${path}: unit escape import`);
    if (
      ts.isPropertyAccessExpression(node) &&
      node.expression.getText(source) === 'Bun' &&
      /^(spawn|spawnSync|Worker|dlopen)$/.test(node.name.text)
    )
      errors.push(`${path}: unit subprocess escape`);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return errors;
}
export function scanPolicies(paths: string[], unit: boolean): void {
  const config = unit ? { patterns: [] } : privatePatterns();
  const errors = paths.flatMap((path) => {
    const text = readFileSync(path, 'utf8');
    return unit ? unitIsolation(path, text) : neutrality(path, text, config);
  });
  if (errors.length) throw new Error(errors.join('\n'));
}

export function browserBoundary(inputs: string[]): string[] {
  return inputs.filter((path) =>
    /(?:node:|bun:|packages\/(?:server|live|tools|agents)\/|packages\/core\/src\/(?!contracts\/))/.test(
      path,
    ),
  );
}

// A variable that a coding agent reads is a fact about that agent, not about a voice provider.
const agentVariables = {
  path: 'packages/server/src/bootstrap/coding-agents.ts',
  names: new Set(['OPENROUTER_API_KEY']),
};

export function liveProviderNeutrality(path: string, text: string): string[] {
  if (providerPath(path)) return [];
  const checked = path === 'schemas/runtime.json' ? sharedRuntimeSchema(text) : text;
  const source = ts.createSourceFile(path, checked, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  function visit(node: ts.Node) {
    const value = liveVocabularyNode(node);
    const allowed = path === agentVariables.path && agentVariables.names.has(value ?? '');
    const violation = value === undefined || allowed ? undefined : providerTerm(value);
    if (violation) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      errors.push(`${path}:${line + 1}: Live provider ${violation}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return errors;
}

function sharedRuntimeSchema(text: string): string {
  const shared = JSON.parse(text) as Record<string, unknown>;
  delete shared['x-live-provider-defs'];
  return JSON.stringify(shared, null, 2);
}

function liveVocabularyNode(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isIdentifier(node))
    return node.text;
  return undefined;
}

function providerTerm(value: string): string | undefined {
  if (liveIds.has(value)) return `adapter ID ${value}`;
  if (
    liveModels.has(value) ||
    /^(?:gpt-live-[\w.-]+|(?:models\/)?gemini-(?:[\w.-]+-live[\w.-]*|live-\d[\w.-]*))$/.test(value)
  )
    return `model ${value}`;
  if (liveEvents.has(value)) return 'event ' + value;
  if (vocabulary.optionKeys.includes(value)) return 'option ' + value;
  if (
    /^(?:@ai-sdk\/|@google\/(?:genai|generative-ai)\b|@anthropic-ai\/|gpt-tokenizer$|openai$)/i.test(
      value,
    )
  )
    return 'SDK ' + value;
  for (const token of value.match(/[a-z0-9.-]+/gi) ?? []) {
    const host = token.toLowerCase().replace(/\.$/, '');
    if (vocabulary.hosts.includes(host)) return 'host ' + host;
  }
  const words =
    value
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? [];
  const provider = words.find((word) => vocabulary.providers.includes(word));
  return provider ? 'identity ' + provider : undefined;
}

export function scanLiveProviderNeutrality(paths: string[]): void {
  const sources = paths.filter((path) => !/(?:^|\/)(?:node_modules|dist)\//.test(path));
  const errors = sources.flatMap((path) =>
    liveProviderNeutrality(path, readFileSync(path, 'utf8')),
  );
  if (errors.length) throw new Error(errors.join('\n'));
}
