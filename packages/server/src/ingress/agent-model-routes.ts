import { parseAgentModelChange, parseAgentOptionsInput } from '@ovh/core';
import { operatorRequest, type ApiOptions } from './api-auth';
import { ServiceUnavailable, revoked } from './api-errors';
import { CapabilityConflict } from './capabilities';
import { validIdentity, type RequestIdentity } from './credentials';
import { readJson } from './request-json';

const routes = new Set([
  'GET /v1/settings/agent-models',
  'PUT /v1/settings/agent-models',
  'POST /v1/settings/agent-options',
]);

const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });

/** Unlike commands and variables, a signed-in operator may change these from anywhere. */
export async function agentModelRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (!routes.has(route)) return;
  const control = options.agentModels;
  if (!control) throw new ServiceUnavailable('Agent settings unavailable');
  if (request.method === 'GET') return reply(control.list());
  if (!operatorRequest(request, options))
    return reply({ error: 'Browser confirmation required for agent settings' }, 403);
  const body = await readJson(request);
  if (!validIdentity(identity)) return revoked();
  try {
    return reply(
      request.method === 'PUT'
        ? control.set(parseAgentModelChange(body))
        : await control.options(parseAgentOptionsInput(body), request.signal),
    );
  } catch (error) {
    if (error instanceof CapabilityConflict) return reply({ error: error.message }, 409);
    throw error;
  }
}
