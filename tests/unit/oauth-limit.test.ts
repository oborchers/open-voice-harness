import { expect, test } from 'bun:test';
import { oauthLimit } from '../../packages/server/src/ingress/oauth-limit';

test('registration defaults bound requests and the limit resets at the next minute', () => {
  let now = 59_999;
  const limit = oauthLimit({}, () => now);
  for (let count = 0; count < 12; count++) expect(limit('/register')).toBeUndefined();
  const response = limit('/register');
  expect(response?.status).toBe(429);
  expect(response?.headers.get('Retry-After')).toBe('1');
  expect(limit('/token')).toBeUndefined();
  now++;
  expect(limit('/register')).toBeUndefined();
});

test('each OAuth request limit can be disabled', () => {
  const limit = oauthLimit(
    { register_per_minute: 0, token_per_minute: 0, authorize_per_minute: 0, revoke_per_minute: 0 },
    () => 0,
  );
  for (const path of ['/register', '/token', '/authorize', '/revoke']) {
    for (let count = 0; count < 61; count++) expect(limit(path)).toBeUndefined();
  }
});
