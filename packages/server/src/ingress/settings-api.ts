import { parseApprovalSettings, parseUserRequestAnswer, parseLiveSettingsInput } from '@ovh/core';
import type { ApiOptions } from './api-auth';
import { ServiceUnavailable, revoked } from './api-errors';
import { operatorRequest } from './api-auth';
import { localOperatorRequest } from './security';
import { validIdentity, type RequestIdentity } from './credentials';
import { operationFor } from './access';
import { capabilityRoute } from './capabilities';
import { agentModelRoute } from './agent-model-routes';
import { clientAccess } from './client-access';
import { readJson } from './request-json';

const json = (value: unknown, status = 200) => Response.json(value, { status });
export async function approvalSettingsRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  if (
    new URL(request.url).pathname !== '/v1/settings/approvals' ||
    !['GET', 'PUT'].includes(request.method)
  )
    return;
  if (!options.approvals) throw new ServiceUnavailable('Approval settings unavailable');
  if (request.method === 'GET') return json(options.approvals.get());
  const value = parseApprovalSettings(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  if (value.mode === 'auto' && !operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for automatic approval' }, 403);
  return json(options.approvals.set(value));
}

export async function capabilitySettingsRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  peer: string | undefined,
): Promise<Response | undefined> {
  if (new URL(request.url).pathname === '/v1/settings/client-access')
    return clientAccess(request, options, identity, peer);
  const models = await agentModelRoute(request, options, identity);
  if (models) return models;
  if (operationFor(request) !== 'unlock') return;
  if (!options.capabilities) throw new ServiceUnavailable('Capability settings unavailable');
  if (!localOperatorRequest(request, options.config.values.server, peer, identity.kind))
    return json({ error: 'Local operator required' }, 403);
  return capabilityRoute(request, options.capabilities, () => validIdentity(identity));
}

export async function answerRequest(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response> {
  if (!options.requestAnswer) throw new ServiceUnavailable('Request answers unavailable');
  const answer = parseUserRequestAnswer(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  const record = options.store.record(answer.requestId);
  const data = record?.data as { input?: { correlationId?: string } } | undefined;
  if (
    data?.input?.correlationId === 'approval-mode:auto' &&
    answer.optionId === 'confirm-auto' &&
    !operatorRequest(request, options)
  )
    return json({ error: 'Browser confirmation required for automatic approval' }, 403);
  return json(await options.requestAnswer(answer));
}

export async function liveSettingsRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === '/v1/settings/voices' && request.method === 'GET') {
    if (!options.liveSettings) throw new ServiceUnavailable('Live settings unavailable');
    const adapter = searchParams.get('adapter') ?? '';
    const language = searchParams.get('language') ?? undefined;
    return json(await options.liveSettings.voices(adapter, language));
  }
  if (pathname !== '/v1/settings/live' || !['GET', 'PUT'].includes(request.method)) return;
  const includeCatalog = searchParams.get('catalog') !== 'false';
  if (!options.liveSettings) throw new ServiceUnavailable('Live settings unavailable');
  if (request.method === 'GET')
    return json(
      await options.liveSettings.get(includeCatalog, searchParams.get('refresh') === 'true'),
    );
  if (!operatorRequest(request, options))
    return json({ error: 'Browser confirmation required for Live settings' }, 403);
  const input = parseLiveSettingsInput(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  return json(await options.liveSettings.set(input, includeCatalog));
}
