import type { McpServerConfig, McpSource } from '@ovh/core/contracts';

const fields = new Set([
  'command',
  'args',
  'env_vars',
  'url',
  'bearer_token_env_var',
  'enabled_tools',
  'disabled_tools',
]);
function object(value: unknown): value is { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function config(value: { [key: string]: unknown }): McpServerConfig | undefined {
  const result: McpServerConfig = {
    transport: typeof value['url'] === 'string' ? 'http' : 'stdio',
  };
  for (const key of ['command', 'url', 'bearer_token_env_var'] as const) {
    if (value[key] !== undefined && typeof value[key] !== 'string') return;
    if (typeof value[key] === 'string') result[key] = value[key];
  }
  for (const key of ['args', 'env_vars', 'enabled_tools', 'disabled_tools'] as const) {
    const entry = value[key];
    if (
      entry !== undefined &&
      (!Array.isArray(entry) || !entry.every((v) => typeof v === 'string'))
    )
      return;
    if (Array.isArray(entry)) result[key] = entry;
  }
  if (result.transport === 'stdio' ? !result.command : !result.url) return;
  if (result.transport === 'http' && !result.bearer_token_env_var) result.oauth = true;
  return result;
}
/** Import declarations only. Never import another client's grants or inline credentials. */
export function importCodex(value: unknown): { servers: McpSource[]; diagnostics: string[] } {
  const servers: McpSource[] = [];
  const diagnostics: string[] = [];
  const entries = object(value) ? value['mcp_servers'] : undefined;
  if (entries === undefined) return { servers, diagnostics };
  if (!object(entries)) return { servers, diagnostics: ['Codex: invalid mcp_servers'] };
  for (const [name, entry] of Object.entries(entries)) {
    if (!object(entry)) {
      diagnostics.push(`Codex ${name}: invalid server`);
      continue;
    }
    if (entry['enabled'] === false) continue;
    const unsupported = Object.keys(entry).filter((key) => !fields.has(key) && key !== 'enabled');
    if (unsupported.length) {
      diagnostics.push(
        `Codex ${name}: unsupported fields ${unsupported.join(', ')}; server omitted`,
      );
      continue;
    }
    const parsed = config(entry);
    if (!parsed) {
      diagnostics.push(`Codex ${name}: invalid server fields`);
      continue;
    }
    servers.push({ name, config: parsed, source: 'codex' });
  }
  return { servers, diagnostics };
}
