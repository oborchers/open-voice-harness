import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import type { ApprovalTarget, JsonValue } from '@ovh/core/contracts';

function object(value: JsonValue | undefined): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function text(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : '';
}

/** Deterministic permission patterns, never a guess from a tool title or model text. */
export function approvalTarget(
  details: { [key: string]: JsonValue },
  workingFolder: string,
  additionalPrograms: readonly string[] = [],
): ApprovalTarget | undefined {
  const action = text(details['kind']);
  const input = object(details['rawInput']);
  if (!isAbsolute(workingFolder)) return;
  const context = resolve(workingFolder);
  if (action === 'execute') return executeTarget(input, context, additionalPrograms);
  if (action === 'read' || action === 'edit') return fileTarget(action, input, context);
  if (action === 'fetch') return fetchTarget(input, context);
  if (action === 'mcp') return mcpTarget(input, context);
  if (action === 'other') {
    const meta = object(object(details['_meta'])['claudeCode']);
    const name = text(meta['toolName']) || text(details['name']);
    const match = /^mcp__([^_]+(?:_[^_]+)*)__([^_]+(?:_[^_]+)*)$/.exec(name);
    if (match) return mcpTarget({ server: match[1]!, tool: match[2]! }, context);
  }
  return;
}
function fileTarget(
  action: 'read' | 'edit',
  input: { [key: string]: JsonValue },
  context: string,
): ApprovalTarget | undefined {
  const file = text(input['file_path']) || text(input['path']);
  if (!file || file.includes('\0')) return;
  const lexical = resolve(context, file);
  if (!inside(context, lexical) || lexical === context) return;
  const target = realFileTarget(context, isAbsolute(file) ? file : context + sep + file);
  if (!target) return;
  return { action, target, context };
}
function fetchTarget(
  input: { [key: string]: JsonValue },
  context: string,
): ApprovalTarget | undefined {
  try {
    const url = new URL(text(input['url']));
    if (!['https:', 'http:'].includes(url.protocol)) return;
    return { action: 'fetch', target: url.host.toLowerCase(), context };
  } catch {
    return;
  }
}
function mcpTarget(
  input: { [key: string]: JsonValue },
  context: string,
): ApprovalTarget | undefined {
  const server = text(input['server']),
    tool = text(input['tool']);
  if (!server || !tool) return;
  return { action: 'mcp', target: JSON.stringify([server, tool]), context };
}
function executeTarget(
  input: { [key: string]: JsonValue },
  context: string,
  additionalPrograms: readonly string[],
): ApprovalTarget | undefined {
  const cwd = text(input['cwd']) || context;
  if (resolve(context, cwd) !== context) return;
  const command = text(input['command']);
  // Reject shell composition, expansions, quoting and interpreter wrappers.
  if (!command || /[\n\r;&|<>$`\\'"(){}*?[\]~!#]/.test(command)) return;
  const words = command.trim().split(/\s+/);
  const program = words[0]!,
    subcommand = words[1] ?? '';
  if (!/^[a-zA-Z0-9_-]+$/.test(program) || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(subcommand)) return;
  const programs = ['git', 'bun', 'npm', 'pnpm', 'yarn', 'cargo', 'go', 'gh', 'uv'];
  if (![...programs, ...additionalPrograms].includes(program)) return;
  if (['run', 'exec', 'x', 'dlx', 'create', 'config'].includes(subcommand)) return;
  if (program === 'git' && words.slice(2).some(unsafeGitArgument)) return;
  return { action: 'execute', target: commandPattern(program, subcommand, command), context };
}
function commandPattern(program: string, subcommand: string, command: string): string {
  const prefix = `${program} ${subcommand}`;
  if (
    ['install', 'i', 'add', 'ci', 'update', 'upgrade'].includes(subcommand) ||
    ['uv pip', 'gh extension'].includes(prefix)
  )
    return command.trim();
  return prefix;
}
function unsafeGitArgument(word: string): boolean {
  return (
    /^(-c|--exec|--upload-pack|--receive-pack|--ext-diff)(=|$)/.test(word) ||
    (word.startsWith('-c') && !word.startsWith('--'))
  );
}
function inside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
}
function realFileTarget(context: string, target: string): string | undefined {
  try {
    const root = realpathSync(context);
    let ancestor = target;
    const tail: string[] = [];
    while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
      const parent = dirname(ancestor);
      tail.unshift(basename(ancestor));
      ancestor = parent;
    }
    const resolved = resolve(realpathSync(ancestor), ...tail);
    if (resolved !== root && inside(root, resolved)) return resolved;
  } catch {
    return;
  }
}
