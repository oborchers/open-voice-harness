import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse as parseToml, TomlError } from 'smol-toml';
import type { ResolvedSources, SkillSource } from '@ovh/core/contracts';
import { markdownMetadata, skillMetadata } from './source-metadata';
import type { SourceLocation } from './source-locations';
import { sourceFile } from './source-files';

/** Follow installed directory aliases and stop cycles by physical directory identity. */
function walk(
  root: string,
  visit: (real: string, installed: string) => boolean,
  diagnostics: string[],
): void {
  if (!existsSync(root)) return;
  const seen = new Set<string>();
  function directory(path: string): void {
    try {
      const real = realpathSync(path);
      if (visit(real, path)) return;
      if (seen.has(real)) return;
      seen.add(real);
      for (const entry of readdirSync(real, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (entry.name.startsWith('.')) continue;
        const child = join(path, entry.name);
        if (entry.isDirectory() || entry.isSymbolicLink()) directory(child);
      }
    } catch (error) {
      diagnostics.push(`${path}: ${String(error)}`);
    }
  }
  directory(root);
}
export function discoverSkills(root: string, source: string, diagnostics: string[]) {
  const skills: { skill: SkillSource; installed: string }[] = [];
  walk(
    root,
    (directory, installed) => {
      const path = join(directory, 'SKILL.md');
      if (!existsSync(path)) return false;
      try {
        const canonical = realpathSync(path);
        const info = skillMetadata(canonical);
        if (info.name !== basename(installed)) throw new Error('Skill name must match directory');
        skills.push({
          skill: { ...info, path: canonical, source, trusted: true },
          installed: join(installed, 'SKILL.md'),
        });
      } catch (error) {
        diagnostics.push(`${path}: ${String(error)}`);
      }
      return true;
    },
    diagnostics,
  );
  return skills;
}
export function discoverAgents(location: SourceLocation, diagnostics: string[]) {
  const definitions: NonNullable<ResolvedSources['agentDefinitions']> = [];
  for (const { root, format } of location.agents) {
    walk(
      root,
      (directory) => {
        for (const entry of readdirSync(directory).sort()) {
          const extension = format === 'codex-toml' ? '.toml' : '.md';
          if (!entry.endsWith(extension)) continue;
          const path = join(directory, entry);
          try {
            const fields = format === 'codex-toml' ? tomlDefinition(path) : markdownMetadata(path);
            const name =
              fields['name'] ??
              (format === 'claude-markdown' ? undefined : basename(entry, extension));
            const description = fields['description'];
            if (
              typeof name !== 'string' ||
              !name.trim() ||
              typeof description !== 'string' ||
              !description.trim()
            )
              throw new Error('Agent definition requires name and description');
            definitions.push({
              name,
              description,
              path: realpathSync(path),
              source: location.name,
              format,
              trusted: true,
            });
          } catch (error) {
            diagnostics.push(`${path}: ${String(error)}`);
          }
        }
        return false;
      },
      diagnostics,
    );
  }
  return definitions;
}

function tomlDefinition(path: string) {
  const content = sourceFile(path, 65536, 'Agent definition');
  try {
    return parseToml(content.text);
  } catch (error) {
    if (!(error instanceof TomlError)) throw error;
    throw new Error(`Invalid TOML at line ${error.line}, column ${error.column}`, { cause: error });
  }
}
