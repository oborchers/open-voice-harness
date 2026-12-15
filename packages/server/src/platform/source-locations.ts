import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { NativeSkillSource, RuntimeConfig, SkillSnapshot } from '@ovh/core/contracts';
import { absolute, environment, globalFolder } from './runtime';

const nativeSkillOrder: readonly NativeSkillSource[] = ['pi', 'codex', 'opencode', 'claude'];

export type SkillRoot = Omit<SkillSnapshot['roots'][number], 'status' | 'diagnostics'>;
export interface SourceLocation {
  name: 'global' | 'project';
  ruleRoot?: string;
  skills: SkillRoot[];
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
/** Editable settings paths are relative to the named OVH home, even with --home. */
export function settingsDisplayPath({ home, cwd }: SourceWorkspace, path: string): string {
  const file = resolve(path);
  return contains(home, file) ? `OVH home: ${relative(home, file)}` : `./${relative(cwd, file)}`;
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
  name: SourceLocation['name'],
  roots: Record<NativeSkillSource, string>,
): SourceLocation {
  return {
    name,
    skills: nativeSkillOrder.map((native) => ({
      kind: 'native',
      native,
      path: join(roots[native], 'skills'),
      scope: name,
    })),
    agents: [
      { root: join(roots.codex, 'agents'), format: 'codex-toml' },
      { root: join(roots.opencode, 'agents'), format: 'opencode-markdown' },
      { root: join(roots.claude, 'agents'), format: 'claude-markdown' },
    ],
  };
}
function standardRoots(location: SourceLocation, ...paths: string[]) {
  location.skills.push(
    ...paths.map((path) => ({ kind: 'standard', scope: location.name, path }) as const),
  );
}
export function sourceLocations(loaded: SourceWorkspace): SourceLocation[] {
  // An explicit OVH home isolates native discovery beside that home, including in tests.
  const standard = resolve(loaded.home) === globalFolder();
  const user = userFolder(loaded.home);
  const xdg = (standard && environment('XDG_CONFIG_HOME')) || join(user, '.config');
  const pi = standard && environment('PI_CODING_AGENT_DIR');
  const global = nativeLocation('global', {
    pi: pi ? absolute(pi === '~' ? '~/' : pi, '.') : join(user, '.pi/agent'),
    codex: (standard && environment('CODEX_HOME')) || join(user, '.codex'),
    claude: (standard && environment('CLAUDE_CONFIG_DIR')) || join(user, '.claude'),
    opencode: join(xdg, 'opencode'),
  });
  global.ruleRoot = loaded.home;
  standardRoots(global, join(user, '.agents/skills'), join(loaded.home, 'skills'));
  return [
    global,
    ...projectFolders(loaded).map((base) => {
      const location = nativeLocation('project', {
        pi: join(base, '.pi'),
        codex: join(base, '.codex'),
        claude: join(base, '.claude'),
        opencode: join(base, '.opencode'),
      });
      location.ruleRoot = base;
      standardRoots(location, join(base, '.agents/skills'), join(base, '.ovh/skills'));
      return location;
    }),
  ];
}
