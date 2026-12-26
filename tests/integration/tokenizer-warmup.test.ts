import { strict as assert } from 'node:assert';
import { expect, test } from 'bun:test';
import { GptLive } from '@ovh/live';
import { profileText } from '@ovh/core';
import type { LiveConnect } from '@ovh/core/contracts';
import { fitsAppend } from '../../packages/live/src/gpt-injection';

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

if (process.argv.includes('--probe-gpt-tokenizer')) {
  assert.throws(() => fitsAppend('cold'), /tokenizer has not been preloaded/);
  connect();
  assert.equal(fitsAppend('warm before any append'), true);
} else {
  test('GPT tokenizer preloads during connection before the first append', () => {
    const probe = Bun.spawnSync([process.execPath, import.meta.path, '--probe-gpt-tokenizer']);
    expect(probe.stderr.toString()).toBe('');
    expect(probe.exitCode).toBe(0);
  });
}
