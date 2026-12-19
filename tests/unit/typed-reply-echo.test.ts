import { expect, test } from 'bun:test';
import type { LiveEvent } from '@ovh/core/contracts';
import { TypedReplyEcho } from '../../packages/server/src/ingress/typed-reply-echo';

const fragment = (
  text: string,
  role: 'user' | 'assistant' = 'assistant',
  providerGen = 1,
): Extract<LiveEvent, { type: 'transcript' }> => ({ type: 'transcript', providerGen, role, text });

test('exact requested readback is stored once while unrelated assistant words remain intact', () => {
  const echo = new TypedReplyEcho();
  expect(echo.transcript(fragment('Before'))).toEqual([fragment('Before')]);
  echo.expect('The red house.', 1);
  expect(echo.transcript(fragment('The '))).toEqual([]);
  expect(echo.transcript(fragment('red house.'))).toEqual([]);
  expect(echo.transcript(fragment('A new answer'))).toEqual([fragment('A new answer')]);
  echo.expect('The red house.', 1);
  expect(echo.transcript(fragment('The '))).toEqual([]);
  expect(echo.transcript(fragment('blue sky.'))).toEqual([fragment('The '), fragment('blue sky.')]);
});

for (const boundary of [
  fragment('Next question', 'user'),
  fragment('Another session', 'assistant', 2),
]) {
  test(`readback matching stops at ${boundary.role} generation ${boundary.providerGen}`, () => {
    const echo = new TypedReplyEcho();
    echo.expect('The red house.', 1);
    expect(echo.transcript(fragment('The '))).toEqual([]);
    expect(echo.transcript(boundary)).toEqual([fragment('The '), boundary]);
  });
}

test('a replacement readback returns pending observations instead of dropping them', () => {
  const echo = new TypedReplyEcho();
  echo.expect('The red house.', 1);
  echo.transcript(fragment('The '));
  expect(echo.expect('Next answer', 1)).toEqual([fragment('The ')]);
  echo.transcript(fragment('Next '));
  expect(echo.clear()).toEqual([fragment('Next ')]);
  expect(echo.transcript(fragment('Later'))).toEqual([fragment('Later')]);
});
