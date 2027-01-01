import type { AgentOptions, ProviderCredentialCheck, SecretSlotList } from '@ovh/core/contracts';
import { ApiError, jsonResponse, mcpSettings } from './api-http';
import type { Api, Json } from './api-types';

const liveSettingsPath = (includeCatalog = true, refresh = false) =>
  refresh && includeCatalog
    ? '/v1/settings/live?refresh=true'
    : includeCatalog
      ? '/v1/settings/live'
      : '/v1/settings/live?catalog=false';
function secretForm(fetch: typeof globalThis.fetch, path: string, fields: Record<string, string>) {
  return fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    body: new URLSearchParams(fields),
  });
}
export function capabilityApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'agentModels' | 'saveAgentModel' | 'agentOptions'> &
  Pick<
    Api,
    | 'capabilities'
    | 'clientAccess'
    | 'changeCapabilities'
    | 'applyCapabilities'
    | 'codingAgentToken'
    | 'selectAgent'
    | 'checkAgent'
  > {
  return {
    ...agentModelApi(fetch, json),
    capabilities: () => json('/v1/settings/capabilities'),
    clientAccess: () => json('/v1/settings/client-access'),
    changeCapabilities: (change) => json('/v1/settings/capabilities', 'PUT', change),
    applyCapabilities: () => json('/v1/settings/capabilities/apply', 'POST', {}),
    selectAgent: (agent) => json('/v1/settings/agent-target', 'PUT', { agent }),
    checkAgent: (agent) => json('/v1/settings/agent-check', 'POST', { agent }),
    codingAgentToken: (change) => json('/v1/settings/coding-agents', 'POST', change),
  };
}

function agentModelApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'agentModels' | 'saveAgentModel' | 'agentOptions'> {
  return {
    agentModels: () => json('/v1/settings/agent-models'),
    saveAgentModel: (change) => json('/v1/settings/agent-models', 'PUT', change),
    async agentOptions(input, signal) {
      return jsonResponse<AgentOptions>(
        await fetch('/v1/settings/agent-options', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
          ...(signal ? { signal } : {}),
        }),
      );
    },
  };
}

export function secretApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'secrets' | 'saveSecret' | 'checkSecret' | 'removeSecret'> {
  return {
    secrets: () => json('/v1/settings/secrets'),
    async removeSecret(reference) {
      return jsonResponse<SecretSlotList>(
        await fetch('/v1/settings/secrets', {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference }),
        }),
      );
    },
    async saveSecret(reference, value, target, separate) {
      const response = await secretForm(fetch, '/settings/secrets', {
        reference,
        value,
        target,
        ...(separate ? { separate: 'true' } : {}),
      });
      if (!response.ok) throw new ApiError(response.status);
    },
    async checkSecret(reference, target) {
      return jsonResponse<ProviderCredentialCheck>(
        await fetch('/v1/settings/secrets/check', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference, target }),
        }),
      );
    },
  };
}

export function voiceSettingsApi(
  json: Json,
): Pick<
  Api,
  | 'earconSettings'
  | 'saveEarconSettings'
  | 'liveSettings'
  | 'saveLiveSettings'
  | 'liveVoices'
  | 'callLimits'
  | 'saveCallLimits'
  | 'canvasPreview'
  | 'saveCanvasPreview'
  | 'updateSettings'
  | 'saveUpdateSettings'
  | 'updateNotice'
> {
  return {
    callLimits: () => json('/v1/settings/call-limits'),
    saveCallLimits: (value) => json('/v1/settings/call-limits', 'PUT', value),
    canvasPreview: () => json('/v1/settings/canvas'),
    saveCanvasPreview: (value) => json('/v1/settings/canvas', 'PUT', value),
    updateSettings: () => json('/v1/settings/updates'),
    saveUpdateSettings: (value) => json('/v1/settings/updates', 'PUT', value),
    updateNotice: () => json('/v1/settings/updates/notice'),
    earconSettings: () => json('/v1/settings/earcons'),
    saveEarconSettings: (value) => json('/v1/settings/earcons', 'PUT', value),
    liveSettings: (includeCatalog, refresh) => json(liveSettingsPath(includeCatalog, refresh)),
    liveVoices: (adapter, language) =>
      json(
        `/v1/settings/voices?${new URLSearchParams({ adapter, ...(language ? { language } : {}) })}`,
      ),
    saveLiveSettings: (value, includeCatalog) =>
      json(liveSettingsPath(includeCatalog), 'PUT', value),
  };
}

export function mcpSettingsApi(
  json: Json,
): Pick<
  Api,
  | 'mcpSettings'
  | 'mcpSaveConnection'
  | 'mcpSetEnabled'
  | 'mcpSetSelected'
  | 'mcpCheckSaved'
  | 'mcpSignIn'
  | 'mcpSignOut'
  | 'mcpReloadTools'
> {
  return {
    mcpSettings: () => json(mcpSettings),
    mcpSaveConnection: (input) => json(`${mcpSettings}/connection`, 'PUT', input),
    mcpSetEnabled: (input) => json(`${mcpSettings}/enabled`, 'PUT', input),
    mcpSetSelected: (input) => json(`${mcpSettings}/selection`, 'PUT', input),
    mcpCheckSaved: (input) => json(`${mcpSettings}/check-saved`, 'POST', input),
    mcpSignIn: (server) => json(`${mcpSettings}/sign-in`, 'POST', { server }),
    mcpReloadTools: (server) => json(`${mcpSettings}/reload-tools`, 'POST', { server }),
    async mcpSignOut(server) {
      await json(`${mcpSettings}/sign-out`, 'POST', { server });
    },
  };
}
