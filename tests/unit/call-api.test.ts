import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { callEnd } from '../../packages/server/src/ingress/call-api';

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
