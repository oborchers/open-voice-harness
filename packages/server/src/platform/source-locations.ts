import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { environment, globalFolder } from './runtime';

export interface SourceLocation {
  name: string;
  rules: string[];
  skills: string[];
  agents: { root: string; format: 'claude-markdown' | 'codex-toml' | 'opencode-markdown' }[];
}
export interface SourceWorkspace {
  cwd: string;
  home: string;
  config: { projectTrusted: boolean; values: RuntimeConfig };
}
function contains(root: string, path: string): boolean {
  const rel = relative(resolve(root), path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
/** Ancestors outside a configured trusted folder never become instruction sources. */
function userFolder(home: string): string {
  return resolve(home) === globalFolder() ? homedir() : dirname(resolve(home));
}

export function sourceDisplayPath(
  { cwd, home }: SourceWorkspace,
  path: string,
  source: string,
  root = dirname(path),
): string {
  if (source === 'project' || (source === 'profile' && contains(cwd, path)))
    return `./${relative(cwd, path)}`;
  const user = userFolder(home);
  if (contains(user, path)) return `~/${relative(user, path)}`;
  return `…/${relative(root, path)}`;
}
function projectFolders({ cwd, home, config }: SourceWorkspace): string[] {
  if (!config.projectTrusted) return [];
  const roots = (config.values.trusted_folders ?? []).filter((root) => contains(root, cwd));
  const boundary = roots.sort((a, b) => a.length - b.length)[0] ?? cwd;
  const user = userFolder(home);
  const chain: string[] = [];
  let current = resolve(cwd);
  while (current !== user) {
    chain.unshift(current);
    if (current === resolve(boundary)) break;
    current = dirname(current);
  }
  return chain;
}
function nativeLocation(
  name: string,
  base: string,
  codex: string,
  claude: string,
  open: string,
): SourceLocation {
  return {
    name,
    rules: [],
    skills: [
      join(codex, 'skills'),
      join(open, 'skills'),
      join(claude, 'skills'),
      join(base, '.agents/skills'),
    ],
    agents: [
      { root: join(codex, 'agents'), format: 'codex-toml' as const },
      { root: join(open, 'agents'), format: 'opencode-markdown' as const },
      { root: join(claude, 'agents'), format: 'claude-markdown' as const },
    ],
  };
}
export function sourceLocations(loaded: SourceWorkspace): SourceLocation[] {
  // An explicit OVH home isolates native discovery beside that home, including in tests.
  const standard = resolve(loaded.home) === globalFolder();
  const user = userFolder(loaded.home);
  const codex = (standard && environment('CODEX_HOME')) || join(user, '.codex');
  const claude = (standard && environment('CLAUDE_CONFIG_DIR')) || join(user, '.claude');
  const xdg = (standard && environment('XDG_CONFIG_HOME')) || join(user, '.config');
  const global = nativeLocation('global', user, codex, claude, join(xdg, 'opencode'));
  global.rules.push(join(loaded.home, 'AGENTS.md'));
  global.skills.push(join(loaded.home, 'skills'));
  return [
    global,
    ...projectFolders(loaded).map((base) => {
      const location = nativeLocation(
        'project',
        base,
        join(base, '.codex'),
        join(base, '.claude'),
        join(base, '.opencode'),
      );
      const override = join(base, 'AGENTS.override.md');
      location.rules.push(
        existsSync(override) ? override : join(base, 'AGENTS.md'),
        join(base, 'CLAUDE.md'),
        join(base, '.claude/CLAUDE.md'),
      );
      location.skills.push(join(base, '.ovh/skills'));
      return location;
    }),
  ];
}
