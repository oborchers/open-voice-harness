import { expect, spyOn, test } from 'bun:test';
import { effectiveConfig, Tokens } from '@ovh/core';
import { api } from '../../packages/server/src/ingress/api';
import type { ApiOptions } from '../../packages/server/src/ingress/api';
import { readJson } from '../../packages/server/src/ingress/request-json';
import { sourceSettingsRoute } from '../../packages/server/src/ingress/source-settings';
import { harness } from './helpers';

function fixture(extra: Partial<ApiOptions> = {}) {
  const h = harness();
  const session = h.store.resume('/project');
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store: h.store,
    tokens: new Tokens(h.db, { hash: (s) => s }, h.ids),
    sessionId: session.id,
    config: effectiveConfig([], false),
    origins: new Set(['http://localhost']),
    openapi: {},
    ...extra,
  });
  const request = (path: string, method = 'GET', body?: string, key = 'key') =>
    route(
      new Request('http://localhost' + path, {
        method,
        headers: { Host: 'localhost', 'Idempotency-Key': key },
        ...(body === undefined ? {} : { body }),
      }),
    );
  return { ...h, session, request };
}

test('invalid JSON, schema, IDs, pagination, missing keys and event cursors remain explicit 400 errors', async () => {
  const f = fixture();
  try {
    for (const [path, method, body, key] of [
      ['/v1/session/connections', 'POST', '{', 'key'],
      ['/v1/session/connections', 'POST', '{}', 'key'],
      ['/v1/conversations', 'POST', undefined, ''],
      ['/v1/conversations/bad', 'GET'],
      ['/v1/conversations?limit=0', 'GET'],
      ['/v1/events?after=bad', 'GET'],
      ['/v1/events?after=999999', 'GET'],
      ['/v1/events?after=9007199254740992', 'GET'],
    ]) {
      const response = await f.request(path!, method, body, key);
      expect(response.status).toBe(400);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect((await response.json()) as object).toHaveProperty('error');
    }
    expect((await f.request('/v1/session', 'POST')).status).toBe(404);
    expect((await f.request('/v1/session')).status).toBe(200);
    const first = await f.request('/v1/session/connections', 'POST', '{"kind":"client"}');
    expect(first.status).toBe(200);
    expect((await f.request('/v1/session/connections', 'POST', '{"kind":"provider"}')).status).toBe(
      409,
    );
  } finally {
    f.store.close();
  }
});

test('unknown exceptions are logged and concealed even before route dispatch', async () => {
  for (const stage of ['settings', 'assets', 'requestAnswer'] as const) {
    for (const failure of [
      new Error('private database detail'),
      new SyntaxError('internal parser'),
      'private value',
    ]) {
      const fail = () => {
        // Exercise the runtime boundary for arbitrary thrown values.
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw failure;
      };
      const f = fixture({ [stage]: fail });
      try {
        const response =
          stage === 'requestAnswer'
            ? await f.request(
                '/v1/requests/answer',
                'POST',
                JSON.stringify({ requestId: 'req_' + '1'.repeat(26), outcome: 'declined' }),
              )
            : await f.request(stage === 'settings' ? '/settings/secrets' : '/client.js');
        expect(response.status).toBe(500);
        expect(await response.json()).toEqual({ error: 'Internal server error' });
        expect(f.store.events(0).find((event) => event.type === 'runtime.failure')?.data).toEqual({
          category: 'internal',
          count: 1,
          location: 'api.request',
          errorClass:
            failure instanceof SyntaxError
              ? 'syntax_error'
              : failure instanceof Error
                ? 'exception'
                : 'unknown',
        });
      } finally {
        f.store.close();
      }
    }
  }
  const f = fixture();
  try {
    expect((await f.request('/v1/agents/events', 'POST', '{}')).status).toBe(503);
    expect((await f.request('/v1/requests/answer', 'POST', '{}')).status).toBe(503);
    expect((await f.request('/v1/messages/ask', 'POST', '{}')).status).toBe(503);
  } finally {
    f.store.close();
  }
});

test('JSON body read failures other than malformed JSON remain internal failures', () => {
  const request = new Request('http://localhost', { method: 'POST', body: '{}' });
  const failure = new Error('transport failed');
  spyOn(request, 'json').mockRejectedValue(failure);
  expect(readJson(request)).rejects.toBe(failure);
});

test('source settings report unavailable operations before runtime setup', async () => {
  const f = fixture();
  try {
    for (const endpoint of ['effective', 'rule-files', 'instructions', 'skills']) {
      const response = await f.request(`/v1/settings/${endpoint}`);
      expect(response.status).toBe(503);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
  } finally {
    f.store.close();
  }
});

test('a skill settings write aborts when its operator loses access', async () => {
  const request = new Request('http://localhost/v1/settings/skills', {
    method: 'PUT',
    body: JSON.stringify({ scope: 'global', skill_sources: ['pi'] }),
  });
  const result = await sourceSettingsRoute(
    request,
    {
      sourceSettings: () => {
        throw new Error('An expired request must never reach the settings service');
      },
    },
    () => true,
    () => false,
  );
  expect(result?.status).toBe(401);
});
