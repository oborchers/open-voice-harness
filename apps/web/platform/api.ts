import type { Task } from '@ovh/core/contracts';
import type {
  CostWarnings,
  ConversationAttachment,
  SetupInput,
  SetupResult,
} from '@ovh/core/contracts';
import { ApiError, base, base64, failure, jsonResponse } from './api-http';
import { capabilityApi, mcpSettingsApi, secretApi, voiceSettingsApi } from './api-settings';
import { callControlApi, conversationReads } from './api-conversations';
import type { Api } from './api-types';

export { ApiError } from './api-http';
export type { Api } from './api-types';

async function saveSetup(fetch: typeof globalThis.fetch, input: SetupInput): Promise<SetupResult> {
  const response = await fetch('/v1/setup', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as SetupResult;
}

/** The set flags as query parameters. */
function withFlags(path: string, flags: Record<string, boolean | undefined>): string {
  const set = Object.keys(flags).filter((name) => flags[name]);
  return set.length ? `${path}?${set.map((name) => `${name}=true`).join('&')}` : path;
}

export function httpApi(
  fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
  key: () => string = () => crypto.randomUUID(),
): Api {
  const request = (path: string, method = 'GET', body?: unknown, idempotency?: string) =>
    fetch(path, {
      method,
      credentials: 'same-origin',
      ...(method === 'GET' ? {} : { headers: { 'Idempotency-Key': idempotency ?? key() } }),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  async function json<T>(
    path: string,
    method?: string,
    body?: unknown,
    idempotency?: string,
  ): Promise<T> {
    return jsonResponse<T>(await request(path, method, body, idempotency));
  }
  return {
    ...capabilityApi(fetch, json),
    ...secretApi(fetch, json),
    setupStatus: () => json('/v1/setup'),
    effectiveConfig: () => json('/v1/settings/effective'),
    instructions: () => json('/v1/settings/instructions'),
    reloadInstructions: () => json('/v1/settings/instructions', 'POST'),
    skillSettings: () => json('/v1/settings/skills'),
    reloadSkills: () => json('/v1/settings/skills', 'POST'),
    saveSkillSettings: (input) => json('/v1/settings/skills', 'PUT', input),
    ...mcpSettingsApi(json),
    ...callControlApi(fetch, json),
    saveSetup: (input) => saveSetup(fetch, input),
    ...voiceSettingsApi(json),
    costWarnings: (includeDisabled, signal) =>
      fetch(`/v1/settings/cost-warnings${includeDisabled ? '?includeDisabled=true' : ''}`, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<CostWarnings>),
    saveCostWarnings: (value) => json('/v1/settings/cost-warnings', 'PUT', value),
    async setApprovalMode(mode) {
      await json('/v1/settings/approvals', 'PUT', { mode });
    },
    ...conversationReads(fetch, json),
    create: (reuseEmpty, unlessCallRunning) =>
      json(withFlags(base, { reuseEmpty, unlessCallRunning }), 'POST'),
    rename: (id, title) => json(`${base}/${id}`, 'PATCH', { title }),
    resume: (id, unlessCallRunning) =>
      json(withFlags(`${base}/${id}/resume`, { unlessCallRunning }), 'POST'),
    async remove(id) {
      const response = await request(`${base}/${id}`, 'DELETE');
      if (response.status === 409) {
        const conflict = (await response.json()) as { tasks?: Task[] };
        if (conflict.tasks) return { busy: conflict.tasks };
      }
      if (!response.ok) throw new ApiError(response.status);
      return {};
    },
    async answer(value) {
      await json('/v1/requests/answer', 'POST', value);
    },
    async upload(conversation, { file, name, mediaType }, idempotency) {
      const body = { name, mediaType, data: await base64(file) };
      const path = `${base}/${conversation}/attachments`;
      return (await json<ConversationAttachment>(path, 'POST', body, idempotency)).id;
    },
    message: (conversation, id) => json(`${base}/${conversation}/messages/${id}`),
    cancelMessage: (conversation, id) =>
      json(`${base}/${conversation}/messages/${id}/cancel`, 'POST'),
    async send(conversation, input, idempotency) {
      const message = { ...input, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
      await json(`${base}/${conversation}/messages`, 'POST', message, idempotency);
    },
    async approvalMode() {
      return (await json<{ mode: 'ask' | 'auto' }>('/v1/settings/approvals')).mode;
    },
    async auth() {
      const response = await request('/auth/session');
      if (response.status === 404) return 'none';
      return response.ok ? 'signed-in' : 'signed-out';
    },
  };
}
