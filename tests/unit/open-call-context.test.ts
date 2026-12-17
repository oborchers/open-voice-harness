import { expect, test } from 'bun:test';
import { effectiveConfig, profileText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Call } from '@ovh/core/contracts';
import { startupContext } from '../../packages/live/src/gpt-context';
import { voiceContext } from '../../packages/server/src/ingress/voice-context';
import { fixture } from './relay-fixture';

const strings = effectiveConfig([], false).values.profile.strings;

test('the core profile tells a new model not to send an open call again', () => {
  const text = strings['result_recall_instructions']!;
  expect(text).toContain('was already sent, even by an earlier model');
  expect(text).toContain('Do not send it again. Say its status.');
  expect(text).toContain('An unknown call may have arrived.');
});

// Controls: these already hold on main and guard the safety of the startup context.
for (const state of ['running', 'unknown'] as const) {
  test(`a detached ${state} call stays in the state brief of the next provider session`, () => {
    const f = fixture();
    const id = f.state().id;
    const call: Call = {
      id: parseId('call', 'call_00000000000000000000000007'),
      sessionId: id,
      state,
      data: {
        name: 'mcp_call',
        scope: 'live:1',
        providerCallId: 'detached',
        providerGen: 1,
        input: { name: 'sessions__ask_session', arguments: '{"text":"Which build?"}' },
        deferred: true,
      },
    };
    f.store.putRecord(call);
    const brief = voiceContext(f.store, id);
    expect(JSON.parse(brief.text)).toMatchObject({ calls: [{ id: call.id, state }] });
    // The state brief is admitted before any history, so a full window drops history first.
    const history = Array.from({ length: 60 }, (_, i) => ({
      role: 'user' as const,
      text: `turn ${i}: ` + 'ä😀'.repeat(50),
    }));
    const { event } = startupContext(
      {
        providerGen: 2,
        instructions: profileText('trusted'),
        model: 'test',
        voice: 'test',
        options: { backendModel: 'test' },
        history,
        historyBoundary: profileText('Wait for a new question.'),
        stateBrief: brief,
      },
      900,
    );
    const texts = event.session.input.map((item) => item.content[0]!.text);
    expect(texts.some((text) => text.includes(call.id))).toBe(true);
    expect(texts).not.toContain(history[0]!.text);
    f.done();
  });
}
