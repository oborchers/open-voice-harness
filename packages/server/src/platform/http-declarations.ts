import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type {
  HttpTool,
  HttpDeclaration,
  RuntimeConfig,
  EffectiveConfig,
} from '@ovh/core/contracts';

type HttpConfig = NonNullable<RuntimeConfig['profile']['tools']>;
function origin(tool: HttpTool): string {
  const url = new URL(tool.url);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[{}]/.test(tool.url.split('/').slice(0, 3).join('/'))
  )
    throw new Error('HTTP tool requires a static HTTP(S) origin without credentials');
  if (tool.body !== undefined && ['GET', 'HEAD'].includes(tool.method))
    throw new Error('GET and HEAD tools cannot declare a body');
  return url.origin;
}
function headers(tool: HttpTool): string[] {
  const references: string[] = [];
  for (const [name, value] of Object.entries(tool.headers ?? {})) {
    if (
      !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) ||
      /^(host|content-length|connection|transfer-encoding)$/i.test(name)
    )
      throw new Error('Invalid HTTP header name');
    if (typeof value !== 'string') {
      if (/[\r\n]/.test(value.prefix ?? '')) throw new Error('Invalid HTTP header prefix');
      references.push(value.secret);
    } else if (
      /[\r\n]/.test(value) ||
      /^(authorization|proxy-authorization|cookie|.*api[-_]?key.*)$/i.test(name) ||
      /(?:secret:|Bearer\s|sk-[A-Za-z0-9_-]+|gh[pousr]_|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]+\.)/i.test(
        value,
      )
    )
      throw new Error('HTTP credentials require a structured secret reference');
  }
  return references;
}
export function validateHttpDeclaration(
  tool: HttpTool,
  config: HttpConfig,
  project: boolean,
): void {
  const target = origin(tool);
  const references = headers(tool);
  if (project) {
    for (const reference of references)
      if (!config.http_secret_origins?.[reference]?.includes(target))
        throw new Error(`Project HTTP secret origin is not approved: ${reference}, ${target}`);
    if (tool.allow_redirects && !config.http_redirect_origins?.includes(target))
      throw new Error(`Project HTTP redirects are not approved: ${target}`);
    if (tool.allow_private_network && !config.http_private_origins?.includes(target))
      throw new Error(`Project HTTP private origin is not approved: ${target}`);
  }
}
function files(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => join(directory, name));
}
export function httpDeclarations(
  loaded: { cwd: string; home: string; config: EffectiveConfig },
  parse: (value: unknown) => HttpTool,
): HttpDeclaration[] {
  const config = loaded.config.values.profile.tools ?? {};
  const approvals = trustedApprovals(config, loaded.config.origins);
  const source = loaded.config.origins['profile.tools.http'];
  const projectProfile = source === 'project' || source?.startsWith('profile:project:') === true;
  const result = (config.http ?? []).map((tool) => approved(tool, approvals, projectProfile));
  const directories = config.http_directory
    ? [
        {
          path: isAbsolute(config.http_directory)
            ? config.http_directory
            : resolve(loaded.cwd, config.http_directory),
          project: true,
        },
      ]
    : [
        { path: join(loaded.home, 'tools'), project: false },
        ...(loaded.config.projectTrusted
          ? [{ path: join(loaded.cwd, '.ovh/tools'), project: true }]
          : []),
      ];
  for (const directory of directories) {
    for (const path of files(directory.path)) {
      const tool = parse(JSON.parse(readFileSync(path, 'utf8')));
      result.push(approved(tool, approvals, directory.project));
    }
  }
  const names = result.map((tool) => tool.name);
  if (
    new Set(names).size !== names.length ||
    names.some((name) =>
      [
        'http_result',
        'notify',
        'ask',
        'agent_status',
        'voice_status',
        'call_control',
        'answer',
        'status',
      ].includes(name),
    )
  )
    throw new Error('Duplicate or reserved HTTP tool name');
  return result;
}

function approved(tool: HttpTool, approvals: HttpConfig, project: boolean): HttpDeclaration {
  validateHttpDeclaration(tool, approvals, project);
  return project ? { ...tool, privateOrigins: approvals.http_private_origins ?? [] } : tool;
}

/** A repository cannot grant itself access through its own configuration. */
function trustedApprovals(config: HttpConfig, origins: EffectiveConfig['origins']): HttpConfig {
  const trusted = (path: string) => {
    const source = origins[path];
    return source === 'global' || source?.startsWith('profile:global:') === true;
  };
  return {
    http_secret_origins: Object.fromEntries(
      Object.entries(config.http_secret_origins ?? {}).filter(([key]) =>
        trusted(`profile.tools.http_secret_origins.${key}`),
      ),
    ),
    http_redirect_origins: trusted('profile.tools.http_redirect_origins')
      ? (config.http_redirect_origins ?? [])
      : [],
    http_private_origins: trusted('profile.tools.http_private_origins')
      ? (config.http_private_origins ?? [])
      : [],
  };
}
