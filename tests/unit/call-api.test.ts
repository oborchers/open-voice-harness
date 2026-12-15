import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { callControl, callEnd } from '../../packages/server/src/ingress/call-api';

test('call control handles expiry of browser authentication and a runtime still in setup', async () => {
  const request = new Request('http://127.0.0.1:7878/v1/call/end', {
    method: 'POST',
    headers: { Host: '127.0.0.1:7878' },
  });
  const config = effectiveConfig([], false);
  const local = { kind: 'local', sender: 'local' } as const;
  const expired = {
    kind: 'operator',
    sender: 'owner',
    valid: () => false,
    watch: () => () => {},
  } as const;
  expect(callEnd(request, { config }, expired, '127.0.0.1').status).toBe(401);
  expect(await callEnd(request, { config }, local, '127.0.0.1').json()).toEqual({ ended: false });
  expect(() =>
    callEnd(
      request,
      {
        config,
        endCall() {
          throw new Error('Failure during hangup');
        },
      },
      local,
      '127.0.0.1',
    ),
  ).toThrow('Failure during hangup');
});

test('displayed call control rejects expired identities and requires a direct loopback locally', async () => {
  const local = { kind: 'local', sender: 'local' } as const;
  const operator = {
    kind: 'operator',
    sender: 'owner',
    valid: () => false,
    watch: () => () => {},
  } as const;
  const options = { config: effectiveConfig([], false) };
  const read = new Request('http://127.0.0.1:7878/v1/call', {
    headers: { Host: '127.0.0.1:7878' },
  });
  const end = new Request('http://127.0.0.1:7878/v1/call/ended-call/end', {
    method: 'POST',
    headers: { Host: '127.0.0.1:7878' },
  });
  expect(callControl(read, options, operator, '127.0.0.1').status).toBe(401);
  expect(callControl(read, options, local, '203.0.113.1').status).toBe(403);
  expect(await callControl(read, options, local, '127.0.0.1').json()).toEqual({ call: null });
  expect(await callControl(end, options, local, '127.0.0.1').json()).toEqual({ ended: false });
});
