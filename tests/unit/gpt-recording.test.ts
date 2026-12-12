import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import type { LiveConnect } from '@ovh/core/contracts';
import { GptRecording, recordingConfiguration } from '../../packages/live/src/gpt-recording';

const input: LiveConnect = {
  providerGen: 1,
  model: 'gpt-live-1.1',
  voice: 'marin',
  options: { backendModel: 'test' },
  instructions: profileText('Voice prompt'),
  history: [],
};

test('a fork can change Responses overrides, while voice, delegation and wake rules are inherited', () => {
  const { inherited, overrides } = recordingConfiguration('webrtc', {
    ...input,
    options: {
      ...input.options,
      wakeThreshold: 0,
      provider: {
        acknowledgement_delay_ms: 0,
        responses: {
          hostedTools: [{ type: 'web_search' }],
          reasoning: { effort: 'low' },
          parallel_tool_calls: false,
        },
      },
    },
    idle: { policy: 'standby', standbyAfterSeconds: 20 },
  });
  expect(inherited).toMatchObject({
    model: 'gpt-live-1.1',
    voice: 'marin',
    delegation: 'responses',
    wake: 0,
    standby: 20,
  });
  expect(overrides).toEqual([
    'reasoning',
    'reasoning.effort',
    'parallel_tool_calls',
    'acknowledgement_delay_ms',
  ]);

  const decisions = recordingConfiguration('webrtc', {
    ...input,
    options: { delegation: 'decisions', provider: { acknowledgement_delay_ms: 100 } },
    idle: { policy: 'standby' },
  });
  expect(decisions.inherited).toMatchObject({ delegation: 'decisions', delay: 100, standby: 5 });
  expect(decisions.overrides).toEqual([]);
});

test('recording finalization requires the provider event for the stored session', () => {
  const calls: unknown[] = [];
  const recording = new GptRecording(
    {
      started: (id) => calls.push(id),
      unavailable: () => calls.push('storage disabled'),
      acknowledged: () => {},
      finished: (confirmed, contextTokens) => calls.push({ confirmed, contextTokens }),
    },
    2000,
  );
  recording.started({ id: 'disabled', store: false }, false);
  recording.finish();
  recording.started({ id: 'source', store: true }, false);
  recording.receive('invalid JSON');
  recording.event({ type: 'session.usage.updated' });
  expect(calls).toEqual(['storage disabled', 'source']);
  recording.event({ type: 'session.closed', session: { id: 'other' } });
  expect(calls).toEqual(['storage disabled', 'source', { confirmed: false, contextTokens: 2000 }]);
});
