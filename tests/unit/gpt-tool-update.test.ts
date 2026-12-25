import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import type { LiveConnect } from '@ovh/core/contracts';
import { GptToolUpdate } from '../../packages/live/src/gpt-tool-update';
import type { GptSessionUpdate } from '../../packages/live/src/generated/provider-contracts';
import { virtualTime } from './time';

const input: LiveConnect = {
  history: [],
  providerGen: 1,
  instructions: profileText('Fixture'),
  options: { backendModel: 'gpt-6-luna' },
};

test('a refusal reaches its own update, also after a later one was sent', async () => {
  const frames: GptSessionUpdate[] = [];
  const update = new GptToolUpdate(
    (frame) => frames.push(frame) > 0,
    virtualTime().scheduler,
    () => {},
  );
  const refused: string[] = [];
  const first = update.update(input, [], () => refused.push('first'), undefined);
  const second = update.update(input, [], () => refused.push('second'), undefined);
  update.event('error', { error: { client_event_id: frames[0]!.event_id, message: 'refused' } });
  update.event('session.updated', { client_event_id: frames[1]!.event_id });
  expect(await first).toBe('sent');
  expect(await second).toBe('current-call');
  expect(refused).toEqual(['first']);
});

test('GPT tool update distinguishes a send timeout, rejection, acknowledgment and close', async () => {
  const timer = virtualTime();
  const frames: GptSessionUpdate[] = [];
  const rejections: unknown[] = [];
  let late = 0;
  let transport: 'open' | 'backpressure' | 'closed' = 'open';
  const update = new GptToolUpdate(
    (frame) => {
      frames.push(frame);
      if (transport === 'closed') throw new Error('Closed');
      return transport === 'open';
    },
    timer.scheduler,
    (error) => rejections.push(error),
  );
  const submit = () => update.update(input, [], () => late++, undefined);
  const error = 'Fixture rejected tool catalog';
  const respond = (type: 'session.updated' | 'error', client_event_id = frames.at(-1)!.event_id) =>
    update.event(
      type,
      type === 'error' ? { error: { client_event_id, message: error } } : { client_event_id },
    );

  expect(update.event('session.started', {})).toBe(false);
  expect(respond('session.updated', 'unrelated')).toBe(false);
  const timed = submit();
  timer.advance(3000);
  expect(await timed).toBe('sent');
  expect(frames[0]?.session.delegation.responses).toEqual({ tools: [] });
  const rejected = submit();
  expect(respond('error')).toBe(true);
  expect(await rejected).toBe('next-call');
  const acknowledged = submit();
  expect(respond('session.updated')).toBe(true);
  expect(await acknowledged).toBe('current-call');
  expect(respond('error')).toBe(true);
  expect(late).toBe(2);
  expect(rejections).toHaveLength(2);
  const interrupted = submit();
  update.close();
  expect(await interrupted).toBe('next-call');
  expect(timer.pending).toBe(0);
  transport = 'backpressure';
  expect(await submit()).toBe('next-call');
  transport = 'closed';
  expect(await submit()).toBe('next-call');
});

test('GPT tool updates leave a sent frame unconfirmed without a scheduler', async () => {
  const update = new GptToolUpdate(
    () => true,
    undefined,
    () => {},
  );
  expect(await update.update(undefined, [], () => {}, undefined)).toBe('next-call');
  expect(
    await update.update({ ...input, options: { delegation: 'client' } }, [], () => {}, undefined),
  ).toBe('next-call');
  expect(await update.update(input, [], () => {}, undefined)).toBe('sent');
});
