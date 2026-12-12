import { expect, test } from 'bun:test';
import { effectiveConfig, parseConfig } from '@ovh/core';
import { browserAccess, listenerRejection } from '../../packages/server/src/ingress/access';
import { bindPolicy } from '../../packages/server/src/ingress/security';

const request = (path: string, method = 'GET') =>
  new Request(`http://localhost${path}`, { method });

test('API exposure defaults follow the final public URL and retain explicit profile choices', () => {
  const local = effectiveConfig([], false);
  expect(local.values.server.api_scope).toBe('loopback');
  expect(local.values.server.api_port).toBe(0);
  const layers = [
    {
      name: 'global',
      value: {
        config_version: 1,
        auth: { mode: 'token' },
        server: { public_url: 'https://voice.example' },
      },
    },
  ];
  const remote = effectiveConfig(layers, false);
  expect(remote.values.server.api_scope).toBe('local');
  expect(remote.origins['server.api_scope']).toBe('defaults');
  const unauthenticated = effectiveConfig(
    [
      {
        name: 'global',
        value: { config_version: 1, server: { public_url: 'http://localhost:7878' } },
      },
    ],
    false,
  );
  expect(unauthenticated.values.server.api_scope).toBe('loopback');
  expect(() => bindPolicy(unauthenticated.values)).not.toThrow();
  for (const api_scope of ['local', 'loopback'] as const) {
    const config = effectiveConfig(
      [
        ...layers,
        { name: 'profile', value: { config_version: 1, server: { api_scope, api_port: 7879 } } },
      ],
      false,
    );
    expect(config.values.server.api_scope).toBe(api_scope);
    if (api_scope === 'loopback')
      expect(() => bindPolicy(config.values)).toThrow('separate local API');
    expect(config.origins['server.api_scope']).toBe('profile');
    expect(config.values.server.api_port).toBe(7879);
    expect(config.origins['server.api_port']).toBe('profile');
  }
  for (const server of [
    { api_scope: 'private' },
    { api_scope: 'public' },
    { api_port: -1 },
    { api_port: 65536 },
    { api_port: '7879' },
  ])
    expect(() => parseConfig({ config_version: 1, server })).toThrow();
  expect(() => bindPolicy({ config_version: 1, server: { api_scope: 'local' } })).toThrow('bearer');
});

test('only explicit browser methods and paths escape API isolation', () => {
  const browser = [
    ['GET', '/'],
    ['GET', '/client.js'],
    ['GET', '/auth/login'],
    ['POST', '/auth/logout'],
    ['GET', '/settings/secrets'],
    ['GET', '/v1/audio'],
    ['GET', '/v1/session'],
    ['GET', '/v1/events'],
    ['GET', '/v1/settings/earcons'],
    ['PUT', '/v1/settings/earcons'],
    ['GET', '/v1/settings/live'],
    ['PUT', '/v1/settings/live'],
    ['GET', '/v1/settings/approvals'],
    ['PUT', '/v1/settings/approvals'],
    ['POST', '/v1/requests/answer'],
    ['GET', '/v1/conversations'],
    ['POST', '/v1/conversations'],
    ['GET', '/v1/conversations/conv_id'],
    ['DELETE', '/v1/conversations/conv_id'],
    ['POST', '/v1/conversations/conv_id/resume'],
    ['POST', '/v1/conversations/conv_id/messages'],
    ['POST', '/v1/conversations/conv_id/attachments'],
    ['GET', '/v1/conversations/conv_id/messages/txt_id'],
    ['GET', '/v1/conversations/conv_id/attachments/upl_id'],
  ];
  const agent = [
    ['GET', '/v1'],
    ['GET', '/v1/'],
    ['GET', '/mcp'],
    ['POST', '/mcp'],
    ['GET', '/mcp/new'],
    ['POST', '/v1/session'],
    ['GET', '/v1/config/effective'],
    ['GET', '/v1/openapi.json'],
    ['POST', '/v1/agents/jobs'],
    ...['submit', 'status', 'result', 'cancel'].map((name) => ['POST', `/v1/agents/${name}`]),
    ['PATCH', '/v1/conversations/conv_id'],
    ['GET', '/v1/conversations/conv_id/resume'],
    ['POST', '/v1/conversations/conv_id/new'],
    ['DELETE', '/v1/conversations'],
    ['GET', '/v1/future/endpoint'],
    ['POST', '/v1/audio'],
    ['GET', '/v1/conversations/conv_id/messages'],
    ['DELETE', '/v1/conversations/conv_id/attachments/upl_id'],
    ['POST', '/v1/conversations/conv_id/messages/txt_id'],
    ['GET', '/v1/conversations/conv_id/attachments/upl_id/extra'],
  ];
  for (const [cases, expected] of [
    [browser, true],
    [agent, false],
  ] as const) {
    for (const [method, path] of cases) {
      const req = request(path!, method);
      expect(browserAccess(req)).toBe(expected);
      expect(listenerRejection(req, 'shared')).toBeUndefined();
      expect(listenerRejection(req)).toBeUndefined();
      expect(listenerRejection(req, expected ? 'browser' : 'api')).toBeUndefined();
      expect(listenerRejection(req, expected ? 'api' : 'browser')?.status).toBe(404);
    }
  }
});
