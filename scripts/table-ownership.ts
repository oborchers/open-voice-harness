import ts from 'typescript';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

interface Owner {
  name: string;
  folders: string[];
  files: string[];
  tables?: string[];
  /** Tables that one file of the owner writes, so that no second path grows beside it. */
  writers?: Record<string, string>;
}
const load = createRequire(import.meta.url);
const { coreOwnership } = load('../.dependency-cruiser-ownership.cjs') as {
  coreOwnership: Owner[];
};
const coreRoot = 'packages/core/src';

function tableOwners(owners: Owner[]): Map<string, string> {
  const tables = new Map<string, string>();
  for (const owner of owners)
    for (const table of owner.tables ?? []) {
      if (tables.has(table)) throw new Error(`table-ownership: duplicate owner for ${table}`);
      tables.set(table, owner.name);
    }
  return tables;
}

// Resolve the bounded table lists used by owner cleanup operations. Unknown
// expressions remain markers so a dynamic write target fails rather than vanishes.
function loopValues(node: ts.Identifier): string[] {
  for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
    if (!ts.isForOfStatement(parent) || !ts.isVariableDeclarationList(parent.initializer)) continue;
    const name = parent.initializer.declarations[0]?.name;
    if (
      name &&
      ts.isIdentifier(name) &&
      name.text === node.text &&
      ts.isArrayLiteralExpression(parent.expression)
    )
      return parent.expression.elements.flatMap((item) => strings(item));
  }
  return ['__dynamic__'];
}
function combine(left: string[], right: string[]): string[] {
  return left.flatMap((prefix) => right.map((suffix) => prefix + suffix));
}
function strings(node: ts.Node): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isIdentifier(node)) return loopValues(node);
  if (ts.isParenthesizedExpression(node)) return strings(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return combine(strings(node.left), strings(node.right));
  if (ts.isTemplateExpression(node)) {
    let result = [node.head.text];
    for (const span of node.templateSpans)
      result = combine(
        result,
        strings(span.expression).map((text) => text + span.literal.text),
      );
    return result;
  }
  return ['__dynamic__'];
}

function sqlTargets(sql: string): Array<{ table: string; schema: boolean }> {
  // Ignore SQL comments and string values. Quoted identifiers stay identifiers.
  const tokens = (
    sql.match(
      /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`[^`]*`|\[[^\]]*\]|[\w]+|[^\s]/g,
    ) ?? []
  )
    .filter((token) => !token.startsWith('--') && !token.startsWith('/*'))
    .map((token) =>
      token.startsWith("'") ? '?' : token.replace(/^["`[]|["`\]]$/g, '').toLowerCase(),
    );
  const targets: Array<{ table: string; schema: boolean }> = [];
  for (let i = 0; i < tokens.length; i++) {
    const verb = tokens[i];
    let at = i + 1;
    const schema = verb === 'create' && tokens[at] === 'table';
    if (schema) {
      at++;
      if (tokens[at] === 'if') at += 3;
    } else if (verb === 'insert' || verb === 'replace') {
      if (tokens[at] === 'or') at += 2;
      if (tokens[at++] !== 'into') continue;
    } else if (verb === 'update') {
      if (tokens[at] === 'or') at += 2;
      if (tokens[at] === 'set') continue; // UPSERT updates the INSERT target.
    } else if (verb === 'delete' && tokens[at++] === 'from') {
      // The next token is the deletion target.
    } else continue;
    if (tokens[at + 1] === '.') at += 2;
    let after = at + 1;
    if (tokens[after] === 'as') after += 2;
    if (tokens[after] === 'indexed') after += 3;
    else if (tokens[after] === 'not' && tokens[after + 1] === 'indexed') after += 2;
    if (verb === 'update' && tokens[after] !== 'set') continue;
    targets.push({ table: tokens[at] ?? '__dynamic__', schema });
  }
  return targets;
}

export function tableOwnershipErrors(
  path: string,
  source: string,
  owners = coreOwnership,
  created?: Set<string>,
): string[] {
  const matches = owners.filter(
    (owner) =>
      owner.files.includes(path) || owner.folders.some((folder) => path.startsWith(folder + '/')),
  );
  if (matches.length !== 1) return [`table-ownership: ${path} has ${matches.length} owners`];
  const owner = matches[0]!.name;
  const tables = tableOwners(owners);
  const writers = new Map(owners.flatMap((each) => Object.entries(each.writers ?? {})));
  const errors = new Set<string>();
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node): void {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateExpression(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    ) {
      for (const sql of strings(node))
        for (const target of sqlTargets(sql)) {
          if (target.schema) created?.add(target.table);
          const expected = tables.get(target.table);
          const writer = writers.get(target.table);
          if (writer && writer !== path && !target.schema && owner !== 'schema')
            errors.add(`table-ownership: ${path}: only ${writer} writes ${target.table}`);
          else if (
            !expected ||
            (!target.schema && owner !== expected && owner !== 'composition' && owner !== 'schema')
          )
            errors.add(
              `table-ownership: ${path}: ${owner} cannot write ${target.table} (owner ${expected ?? 'unassigned'})`,
            );
        }
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return [...errors];
}

/** A listed table that no schema step creates is a leftover of the map. */
function leftoverErrors(owners: Owner[], created: Set<string>): string[] {
  return [...tableOwners(owners)]
    .filter(([table]) => !created.has(table))
    .map(
      ([table, owner]) => `table-ownership: ${owner} lists ${table}, which no schema step creates`,
    );
}

/** A map file of its own describes all of `root`, as the default map describes all of core. */
export async function checkTableOwnership(root = coreRoot, map?: string): Promise<number> {
  const owners = map
    ? (load(resolve(map)) as { coreOwnership: Owner[] }).coreOwnership
    : coreOwnership;
  const errors: string[] = [];
  const created = new Set<string>();
  let count = 0;
  for (const path of new Bun.Glob('**/*.ts').scanSync(root)) {
    const source = await Bun.file(`${root}/${path}`).text();
    errors.push(...tableOwnershipErrors(path, source, owners, created));
    count++;
  }
  // Other roots hold single examples, which create only what they write.
  if (map || root === coreRoot) errors.push(...leftoverErrors(owners, created));
  if (errors.length) throw new Error(errors.join('\n'));
  return count;
}
if (import.meta.main)
  console.log(
    `table-ownership: ${await checkTableOwnership(process.argv[2], process.argv[3])} core files checked`,
  );
