import { expect, test } from 'bun:test';
import { effectiveConfig, parseConfig } from '@ovh/core';
import {
  allowed,
  listenerRejection,
  operationFor,
  type ListenerAccess,
} from '../../packages/server/src/ingress/access';
import {
  bindPolicy,
  directLoopbackOrigin,
  localOperatorRequest,
} from '../../packages/server/src/ingress/security';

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
    ['GET', '/v1/settings/secrets'],
    ['GET', '/settings'],
    ['GET', '/settings/api-keys'],
    ['GET', '/c/conv_01J8Z3Q4M5N6P7R8S9T0V1W2X3'],
    ['GET', '/c/unknown'],
    ['GET', '/v1/audio'],
    ['GET', '/v1/session'],
    ['GET', '/v1/events'],
    ['GET', '/v1/settings/call-limits'],
    ['PUT', '/v1/settings/call-limits'],
    ['GET', '/v1/settings/earcons'],
    ['PUT', '/v1/settings/earcons'],
    ['GET', '/v1/settings/live'],
    ['GET', '/v1/settings/effective'],
    ['GET', '/v1/settings/rule-files'],
    ['GET', '/v1/settings/instructions'],
    ['POST', '/v1/settings/instructions'],
    ['GET', '/v1/settings/mcp'],
    ['POST', '/v1/settings/mcp/sign-in'],
    ['POST', '/v1/settings/mcp/sign-out'],
    ['GET', '/v1/settings/mcp/callback'],
    ['PUT', '/v1/settings/live'],
    ['GET', '/v1/settings/approvals'],
    ['PUT', '/v1/settings/approvals'],
    ['POST', '/v1/requests/answer'],
    ['GET', '/v1/conversations'],
    ['POST', '/v1/conversations'],
    ['GET', '/v1/conversations/conv_id'],
    ['PATCH', '/v1/conversations/conv_id'],
    ['DELETE', '/v1/conversations/conv_id'],
    ['POST', '/v1/conversations/conv_id/resume'],
    ['POST', '/v1/conversations/conv_id/messages'],
    ['POST', '/v1/conversations/conv_id/attachments'],
    ['GET', '/v1/conversations/conv_id/messages/txt_id'],
    ['GET', '/v1/conversations/conv_id/attachments/upl_id'],
  ];
  const agent = [
    ['GET', '/mcp'],
    ['POST', '/mcp'],
    ['GET', '/v1/config/effective'],
    ['GET', '/v1/openapi.json'],
    ['POST', '/v1/session/connections'],
    ['POST', '/v1/agents/events'],
    ...['submit', 'status', 'result', 'cancel'].map((name) => ['POST', `/v1/agents/${name}`]),
  ];
  const unknown = [
    ['GET', '/v1'],
    ['GET', '/v1/'],
    ['GET', '/c'],
    ['GET', '/c/a/b'],
    ['POST', '/c/conv_01J8Z3Q4M5N6P7R8S9T0V1W2X3'],
    ['GET', '/mcp/new'],
    ['POST', '/v1/session'],
    ['POST', '/v1/agents/jobs'],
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
      expect(operationFor(req)).toBeDefined();
      expect(listenerRejection(req, 'shared')).toBeUndefined();
      expect(listenerRejection(req)).toBeUndefined();
      expect(listenerRejection(req, expected ? 'browser' : 'api')).toBeUndefined();
      expect(listenerRejection(req, expected ? 'api' : 'browser')?.status).toBe(404);
    }
  }
  for (const [method, path] of unknown)
    for (const listener of ['shared', 'browser', 'api'] as const)
      expect(listenerRejection(request(path!, method), listener)?.status).toBe(404);
});

test('authorization matrix covers every role and operation on each listener', () => {
  const operations = [
    'operator',
    'events',
    'local-operator',
    'service-info',
    'backend-event',
    'agent',
    'submit',
    'transcript:verify',
    'mcp',
    'assets',
    'secrets',
    'mcp-settings',
    'login',
    'account',
    'oauth',
    'consent',
  ] as const;
  type Rule = (typeof operations)[number];
  const operator: Rule[] = [
    'operator',
    'events',
    'assets',
    'secrets',
    'mcp-settings',
    'login',
    'account',
    'consent',
  ];
  const agent: Rule[] = [
    'service-info',
    'backend-event',
    'agent',
    'submit',
    'mcp',
    'transcript:verify',
  ];
  const local = operations.filter(
    (operation) => !['submit', 'oauth', 'consent', 'transcript:verify'].includes(operation),
  );
  const matrix = {
    shared: { operator, local, 'local-token': [...agent, 'events'], 'oauth-client': [] },
    browser: { operator, local: [], 'local-token': [], 'oauth-client': ['agent', 'submit', 'mcp'] },
    api: { operator: [], local: [], 'local-token': agent, 'oauth-client': [] },
  } satisfies Record<ListenerAccess, Record<Parameters<typeof allowed>[0], Rule[]>>;
  for (const [listener, identities] of Object.entries(matrix))
    for (const [identity, rights] of Object.entries(identities))
      for (const operation of operations) {
        expect(
          allowed(identity as keyof typeof identities, operation, listener as ListenerAccess),
        ).toBe((rights as Rule[]).includes(operation));
      }
});

test('direct browser access requires a loopback Host on the active listener port', () => {
  const server = { ...effectiveConfig([], false).values.server, host: '127.0.0.1', port: 7878 };
  for (const [host, permitted] of [
    ['localhost:7878', true],
    ['127.0.0.1:7878', true],
    ['[::1]:7878', true],
    ['outside.example:7878', false],
    ['localhost:8080', false],
  ] as const) {
    const origin = `http://${host}`;
    const req = new Request(`${origin}/v1/settings/mcp/sign-in`, {
      method: 'POST',
      headers: { Host: host, Origin: origin },
    });
    expect(directLoopbackOrigin(req, server, '127.0.0.1')).toBe(permitted ? origin : undefined);
    expect(localOperatorRequest(req, server, '127.0.0.1', 'local')).toBe(permitted);
  }
});
