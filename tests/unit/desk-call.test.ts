/** The caller of a route that senders and the user share. */
import { expect, test } from 'bun:test';
import {
  author,
  body,
  deskRequest,
  json,
  reader,
} from '../../packages/server/src/ingress/desk-call';
import type { RequestIdentity } from '../../packages/server/src/ingress/credentials';

const local = { kind: 'local', sender: 'local' } as RequestIdentity;
const operator = { kind: 'operator', sender: 'operator' } as RequestIdentity;
const token = {
  kind: 'local-token',
  sender: 'chief',
  owner: 'chief',
} as unknown as RequestIdentity;

function call(identity: RequestIdentity, headers: Record<string, string> = {}, valid = true) {
  const request = new Request('http://localhost/v1/documents', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: '{}',
  });
  return { request, url: new URL(request.url), identity, valid: () => valid };
}
const asUser = () => true;
const noUser = () => false;

async function readerOf(identity: RequestIdentity, headers = {}, isUser = noUser) {
  let found: unknown;
  await deskRequest(call(identity, headers), isUser, (given) => {
    found = reader(given);
    return json({});
  });
  return found;
}

test('the user reads without a principal, every other caller as a sender', async () => {
  expect(await readerOf(operator)).toEqual({});
  expect(await readerOf(local, { 'sec-fetch-site': 'same-origin' })).toEqual({});
  expect(await readerOf(local, {}, asUser)).toEqual({});
  expect(await readerOf(local)).toHaveProperty('principal');
  expect(await readerOf(token, { 'sec-fetch-site': 'same-origin' })).toHaveProperty('principal');
});

test('a credential revoked while the body arrives gets nothing done', async () => {
  let done = false;
  const response = await deskRequest(call(token, {}, false), noUser, async (given) => {
    await body(given);
    done = true;
    return json({ name: author(given).name });
  });
  expect(response?.status).toBe(401);
  expect(done).toBe(false);
});

test('any other failure goes on to the server', async () => {
  const failed = deskRequest(call(token), noUser, () => {
    throw new Error('broken');
  });
  const error = await failed.catch((thrown: Error) => thrown);
  expect(error).toMatchObject({ message: 'broken' });
});
