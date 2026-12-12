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

const providerHosts: Record<string, readonly string[]> = {
  // Official endpoints are permitted only in their provider adapter.
  'packages/agents/src/model-provider.ts': ['api.anthropic.com', 'api.openai.com'],
  'packages/live/src/summary.ts': ['api.openai.com'],
  'packages/live/src/model-catalogs.ts': ['api.openai.com', 'generativelanguage.googleapis.com'],
  'packages/agents/src/model-capabilities.ts': ['openrouter.ai'],
  'packages/server/src/platform/web-search.ts': [
    'api.search.brave.com',
    'api.tavily.com',
    'api.exa.ai',
  ],
};

export function neutrality(path: string, text: string, config = privatePatterns()): string[] {
  const errors: string[] = [];
  errors.push(...trackedNeutrality(path, text, config));
  if (/(?:\/Users\/|\/home\/)[a-z]/i.test(text)) errors.push(`${path}: personal home path`);
  for (const match of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
    const host = match[1];
    if (
      host &&
      !/^(localhost|127\.0\.0\.1|example\.(org|com|net)|json-schema\.org)$/.test(host) &&
      !providerHosts[path]?.includes(host)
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

export function liveProviderNeutrality(path: string, text: string): string[] {
  if (
    path.startsWith('packages/live/') ||
    path === 'packages/server/src/bootstrap/live-registry.ts'
  )
    return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const errors: string[] = [];
  function visit(node: ts.Node) {
    const value = liveVocabularyNode(node);
    const violation = value === undefined ? undefined : providerTerm(value);
    if (violation) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      errors.push(`${path}:${line + 1}: Live provider ${violation}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return errors;
}

function liveVocabularyNode(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) return node.text;
  if (
    ts.isIdentifier(node) &&
    (ts.isPropertyAccessExpression(node.parent) ||
      ts.isPropertyAssignment(node.parent) ||
      ts.isPropertySignature(node.parent)) &&
    node.parent.name === node
  )
    return node.text;
  return undefined;
}

function providerTerm(value: string): string | undefined {
  if (liveIds.has(value)) return `adapter ID ${value}`;
  if (
    liveModels.has(value) ||
    /^(?:gpt-live-[\w.-]+|gemini-[\w.-]+-live[\w.-]*|models\/gemini-[\w.-]+-live[\w.-]*)$/.test(
      value,
    )
  )
    return `model ${value}`;
  if (liveEvents.has(value)) return 'event ' + value;
  for (const token of value.match(/[a-z0-9.-]+/gi) ?? []) {
    const host = token.toLowerCase().replace(/\.$/, '');
    if (vocabulary.hosts.includes(host)) return 'host ' + host;
  }
  return undefined;
}

export function scanLiveProviderNeutrality(paths: string[]): void {
  const sources = paths.filter((path) => !/(?:^|\/)(?:node_modules|dist)\//.test(path));
  const errors = sources.flatMap((path) =>
    liveProviderNeutrality(path, readFileSync(path, 'utf8')),
  );
  if (errors.length) throw new Error(errors.join('\n'));
}
