import { privatePatterns, trackedNeutrality } from './neutrality';
import ts from 'typescript';
import { readFileSync } from 'node:fs';

const providerHosts: Record<string, readonly string[]> = {
  // Official endpoints are permitted only in their provider adapter.
  'packages/agents/src/model-provider.ts': ['api.anthropic.com', 'api.openai.com'],
  'packages/server/src/platform/summary.ts': ['api.openai.com'],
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
