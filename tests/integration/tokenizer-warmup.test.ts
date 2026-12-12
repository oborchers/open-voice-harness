import { strict as assert } from 'node:assert';
import { expect, test } from 'bun:test';
import { ClientDispatcher, GptLive } from '@ovh/live';
import { externalEnvelope, profileText, taskText } from '@ovh/core';
import type { LiveConnect } from '@ovh/core/contracts';
import { fitsAppend } from '../../packages/live/src/gpt-injection';
import { harness } from '../unit/helpers';
import { virtualTime } from '../unit/time';

const input: LiveConnect = {
  model: 'fixture',
  voice: 'fixture',
  options: { backendModel: 'fixture' },
  instructions: profileText('Fixture'),
  history: [],
  providerGen: 1,
};

function connect() {
  let opened = false;
  const live = new GptLive({
    open() {
      assert.equal(fitsAppend('ready before the socket opens'), true);
      opened = true;
      return { send: () => true, close() {} };
    },
  });
  live.connect(input);
  assert.equal(opened, true);
  live.close();
}

function startDispatcher() {
  const { store } = harness();
  try {
    const id = store.create('/test').id;
    const client = new ClientDispatcher({
      scheduler: virtualTime().scheduler,
      input,
      ports: {
        model: { turn: () => Promise.resolve({ text: '', toolCalls: [], finish: 'stop' }) },
        instructions: input.instructions,
        task: taskText('Fixture'),
        now: () => 0,
        envelope: (text) =>
          externalEnvelope(store, id, {
            id: 'fixture',
            kind: 'internal',
            source: 'test',
            time: new Date(0).toISOString(),
            text,
          }),
        validate: () => true,
        strings: { clarify: '', progress: '' },
      },
      emit() {},
      send() {},
    });
    client.close();
  } finally {
    store.close();
  }
}

if (process.argv.includes('--probe-gpt-tokenizer')) {
  assert.throws(() => fitsAppend('cold'), /tokenizer has not been preloaded/);
  if (process.argv.at(-1) === 'dispatcher') startDispatcher();
  else connect();
  assert.equal(fitsAppend('warm before any append'), true);
} else {
  for (const mode of ['connection', 'dispatcher'])
    test('GPT tokenizer preloads during ' + mode + ' before the first append', () => {
      const probe = Bun.spawnSync([
        process.execPath,
        import.meta.path,
        '--probe-gpt-tokenizer',
        mode,
      ]);
      expect(probe.stderr.toString()).toBe('');
      expect(probe.exitCode).toBe(0);
    });
}
