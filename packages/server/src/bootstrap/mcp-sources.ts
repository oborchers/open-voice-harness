import { parseMcp } from '@ovh/core';
import type { EffectiveConfig, McpSource, McpLayer } from '@ovh/core/contracts';
import { importCodex } from '@ovh/tools';
import { readLayer, absolute } from '../platform/runtime';
import { codexConfigPath } from '../platform/mcp-runtime';

type Workspace = { cwd: string; home: string; config: EffectiveConfig };

function readLayers(loaded: Workspace) {
  const diagnostics: string[] = [];
  const layers: { name: string; value: McpLayer }[] = [];
  const paths = {
    global: `${loaded.home}/mcp.toml`,
    ...(loaded.config.projectTrusted ? { project: `${loaded.cwd}/.ovh/mcp.toml` } : {}),
  };
  for (const [name, path] of Object.entries(paths)) {
    try {
      const raw = readLayer(path);
      if (raw !== undefined) layers.push({ name, value: parseMcp(raw) });
    } catch {
      diagnostics.push(`MCP ${name}: invalid mcp.toml`);
    }
  }
  return { layers, diagnostics, paths };
}

export function mcpSources(loaded: Workspace) {
  const { layers, diagnostics, paths } = readLayers(loaded);
  const servers = new Map<string, McpSource>();
  let codexPath: string | undefined;
  const imports = [...layers]
    .reverse()
    .find((layer) => layer.value.import_codex !== undefined)?.value;
  if (imports?.import_codex) {
    try {
      const path = imports.codex_path
        ? absolute(imports.codex_path, loaded.home)
        : codexConfigPath();
      codexPath = path;
      const value = readLayer(path);
      if (value === undefined) diagnostics.push('Codex: configuration missing');
      const imported = importCodex(value);
      diagnostics.push(...imported.diagnostics);
      for (const server of imported.servers) servers.set(server.name, server);
    } catch {
      diagnostics.push('Codex: configuration unreadable or malformed');
    }
  }
  for (const layer of layers) {
    for (const [name, config] of Object.entries(layer.value.servers ?? {})) {
      servers.set(name, { name, config, source: layer.name });
    }
  }
  const selected = loaded.config.values.profile.mcp_servers;
  const allServers = [...servers.values()];
  return {
    allServers,
    servers: allServers.filter(({ name }) => !selected || selected.includes(name)),
    paths: { ...paths, ...(codexPath ? { codex: codexPath } : {}) },
    diagnostics,
  };
}
