import {
  parseAgentCheck,
  parseAgentSelection,
  parseCapabilityChange,
  parseCodingAgentTokenChange,
} from '@ovh/core';
import type {
  AgentCheck,
  AgentModelChange,
  AgentModelList,
  AgentOptions,
  AgentOptionsInput,
  CapabilityChange,
  CapabilitySettings,
  CodingAgentTokenChange,
  CodingAgentTokenResult,
} from '@ovh/core/contracts';
import { readJson } from './request-json';

export interface CapabilityControl {
  get(): CapabilitySettings;
  set(change: CapabilityChange): CapabilitySettings;
  /** Deletes what the settings stored for the agents that a saved change removed. */
  forget(change: CapabilityChange): Promise<void>;
  apply(): CapabilitySettings;
  token(change: CodingAgentTokenChange): CodingAgentTokenResult;
  check(name: string): Promise<AgentCheck>;
  select(name: string | null): CapabilitySettings;
}

/** The model and thinking level per agent. A signed-in operator may use these from anywhere. */
export interface AgentModelControl {
  list(): AgentModelList;
  set(change: AgentModelChange): AgentModelList;
  options(input: AgentOptionsInput, abandoned: AbortSignal): Promise<AgentOptions>;
}

/** A refused change with an explanation the local operator can act on. */
export class CapabilityConflict extends Error {}

const routes = new Set([
  'GET /v1/settings/capabilities',
  'PUT /v1/settings/capabilities',
  'POST /v1/settings/capabilities/apply',
  'POST /v1/settings/coding-agents',
  'POST /v1/settings/agent-check',
  'PUT /v1/settings/agent-target',
]);

export async function capabilityRoute(
  request: Request,
  control: CapabilityControl,
  valid: () => boolean,
): Promise<Response | undefined> {
  const route = `${request.method} ${new URL(request.url).pathname}`;
  if (!routes.has(route)) return;
  const reply = (value: unknown, status = 200) =>
    Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
  try {
    if (request.method === 'GET') return reply(control.get());
    if (route.endsWith('/apply')) return reply(control.apply());
    const body = await readJson(request);
    if (!valid()) return reply({ error: 'Credential expired or revoked' }, 401);
    if (route.endsWith('/agent-check'))
      return reply(await control.check(parseAgentCheck(body).agent));
    if (route.endsWith('/agent-target'))
      return reply(control.select(parseAgentSelection(body).agent));
    if (!route.startsWith('PUT')) return reply(control.token(parseCodingAgentTokenChange(body)));
    const change = parseCapabilityChange(body);
    const settings = control.set(change);
    await control.forget(change);
    return reply(settings);
  } catch (error) {
    if (error instanceof CapabilityConflict) return reply({ error: error.message }, 409);
    throw error;
  }
}
