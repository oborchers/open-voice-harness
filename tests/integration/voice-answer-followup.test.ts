import { answerArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime } from '../fixtures/runtime';
import { previousMessageRouting } from '../fixtures/message-access';
import { client, provider } from './live-tool-helper';
import { virtualTime } from '../unit/time';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

test('fake provider omits answer, receives server correction and returns the answer through the real tool', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-answer-followup-'));
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    [
      'config_version=1',
      '[profile.live]',
      'adapter="gpt-live"',
      '[profile.live.adapters.gpt-live]',
      'model="test"',
      'voice="nuri"',
      'responsesModel="test"',
      'transport="websocket"',
      '[profile.dispatcher]',
      'adapter="openai"',
      'model="test"',
      'api_key="env:OPENAI_API_KEY"',
    ].join('\n'),
  );
  const options = { cwd, home, port: 0 };
  previousMessageRouting(options);
  const peer = provider();
  const time = virtualTime();
  const runtime = startTestRuntime(options, {
    liveSockets: peer.factory,
    liveScheduler: time.scheduler,
  });
  cleanup.push(() => runtime.close());
  await client(runtime.url, cleanup);
  const question = runtime.messages.ask({
    sender: 'Worker',
    question: 'Red or blue?',
    idempotency_key: 'q',
  });
  const delivery = runtime.messages.ports.attention.take?.('pause');
  if (!delivery) throw new Error('Expected the question delivery');
  runtime.messages.ports.attention.settle?.(delivery.attemptId, { outcome: 'accepted' });
  runtime.messages.ports.attention.settle?.(delivery.attemptId, { outcome: 'uncertain' });
  peer.receive({ type: 'session.input_transcript.delta', delta: 'Red', event_id: 'red-input' });
  peer.receive({ type: 'session.output_transcript.delta', delta: 'I will send red back.' });
  peer.receive({
    type: 'session.input_transcript.delta',
    delta: 'Please return red.',
    event_id: 'red-tail',
  });
  const corrections = () =>
    peer.requests.filter(
      (frame) =>
        frame['type'] === 'session.commentary.append' &&
        JSON.stringify(frame).includes('These back-channel questions'),
    );
  time.advance(4999);
  expect(corrections()).toEqual([]);
  expect(runtime.messages.get(question.message.id).details.answer).toBeUndefined();
  time.advance(1);
  expect(corrections()).toHaveLength(1);
  expect(JSON.stringify(corrections()[0])).toContain(question.message.id);
  const result = peer.result('followup-answer');
  peer.call('followup-answer', 'answer', answerArgs(question.message.id, { text: 'Red' }));
  const output = JSON.parse((await result).item.output) as { external: { text: string } };
  expect(JSON.parse(output.external.text)).toMatchObject({ status: 'succeeded' });
  expect(runtime.messages.get(question.message.id).details.answer?.text).toBe('Red');
  time.advance(10000);
  expect(corrections()).toHaveLength(1);
  const sessionId = runtime.messages.ports.sessionId;
  expect(runtime.store.calls(sessionId)).toMatchObject([{ data: { name: 'answer' } }]);
  expect(
    runtime.store.events(0).filter((event) => event.type === 'live.answer_followup'),
  ).toHaveLength(1);
});
