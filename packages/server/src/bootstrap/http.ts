import { parseConfig } from '@ovh/core';
import type { EffectGate, Store } from '@ovh/core';
import { httpTools } from '@ovh/tools';
import type { Tools } from '@ovh/tools';
import type { EffectiveConfig, HttpMcpBridge, JsonValue, SessionId } from '@ovh/core/contracts';
import { httpDeclarations } from '../platform/http-declarations';
import { DeclarativeHttp } from '../platform/http-runtime';
import { secretStore } from '../platform/secrets';
import type { SecretOptions } from '../platform/secrets';
import { toolUsage } from './usage';

/** Reads and checks every declared HTTP tool, including the files in the tool folders. */
export function declaredHttpTools(loaded: { cwd: string; home: string; config: EffectiveConfig }) {
  return httpDeclarations(
    loaded,
    (value) =>
      parseConfig({ config_version: 1, profile: { tools: { http: [value] } } }).profile!.tools!
        .http![0]!,
  );
}

export function installHttp(
  tools: Tools,
  loaded: { cwd: string; home: string; config: EffectiveConfig },
  secrets?: Omit<SecretOptions, 'home'>,
  usage?: { store: Store; sessionId: SessionId },
) {
  const declarations = declaredHttpTools(loaded);
  // Avoid opening a keychain adapter when no HTTP tool was configured.
  const runtime = declarations.length
    ? new DeclarativeHttp({
        root: `${loaded.home}/state`,
        config: loaded.config.values.profile.tools ?? {},
        ...(usage
          ? { credentialed: (name: string) => toolUsage(usage, 'declared_http', name) }
          : {}),
        secrets: {
          get: (name) =>
            secretStore(loaded.config.values.profile.secret_store ?? 'bun', {
              home: loaded.home,
              ...secrets,
            }).get(name),
        },
      })
    : undefined;
  const names = runtime ? httpTools(tools, declarations, runtime) : [];
  return {
    bridge: (gate: EffectGate) => httpBridge(tools, names, gate),
    close: () => runtime?.close(),
  };
}
function resultId(value: JsonValue): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  return typeof value['resultId'] === 'string' ? value['resultId'] : undefined;
}
function httpBridge(tools: Tools, names: string[], gate: EffectGate): HttpMcpBridge {
  const owners = new Map<string, string>();
  return {
    definitions: () => tools.modelDefinitions().filter((tool) => names.includes(tool.name)),
    async invoke(input) {
      if (!names.includes(input.name)) throw new Error('HTTP tool unavailable');
      if (input.name === 'http_result') {
        const args = input.arguments;
        const id =
          args && typeof args === 'object' && !Array.isArray(args) ? args['result_id'] : null;
        if (typeof id !== 'string' || owners.get(id) !== input.principal)
          throw new Error('HTTP result not found for this principal');
      }
      const envelope = await gate.run(
        {
          name: input.name,
          input: input.arguments,
          providerGen: 0,
          scope: 'http',
          providerCallId: `http-mcp:${JSON.stringify([input.principal, input.correlation])}`,
        },
        () => !input.signal.aborted,
        { signal: input.signal, allowedTools: names, canonical: true },
      );
      if (!envelope) throw new Error('HTTP call interrupted or already running');
      const value = JSON.parse(envelope.text) as { result?: JsonValue };
      const id = resultId(value.result ?? null);
      if (id) owners.set(id, input.principal);
      return envelope;
    },
  };
}
