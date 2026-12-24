import { gptCallRejectedMessage } from '@ovh/live';
import { LiveConnectionRejected, type LiveConnect } from '@ovh/core/contracts';
import { fixture as relayFixture } from './relay-fixture';
import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import { liveFixture, sdpOffer } from '../conformance/live';
import { gptDescriptor } from '../../packages/live/src/adapter-descriptors';
import { gptConnectionOptions } from '../../packages/live/src/adapter-settings';
import { gptDelegationUpdateSupported } from '../../packages/live/src/gpt-capabilities';
import { gptWebRtcProvider } from '../../packages/live/src/gpt-webrtc-provider';
import { recordingConfiguration } from '../../packages/live/src/gpt-recording';
import { startup } from '../../packages/live/src/protocol';
import { listGptLiveModels } from '../../packages/live/src/model-catalogs';

for (const transport of ['websocket', 'webrtc'] as const) {
  for (const model of ['gpt-live-1.2', 'gpt-live-1.1'] as const) {
    for (const speechEagerness of [undefined, 'low', 'medium', 'high']) {
      test(`${model} ${transport} speech eagerness ${speechEagerness ?? 'unset'}`, async () => {
        const f = liveFixture('gpt-live', {
          model,
          transport,
          responsesModel: 'gpt-6-luna',
          ...(speechEagerness === undefined ? {} : { speechEagerness }),
        });
        try {
          f.connect(7);
          if (transport === 'webrtc') await f.live.negotiate!(sdpOffer);
          else {
            await Promise.resolve();
            f.peer.receive({ type: 'session.started' });
          }
          const wire = f.peer.requests[0]?.body ?? (JSON.parse(f.peer.sent[0]!) as object);
          expect(wire).toHaveProperty('session.model', model);
          if (model === 'gpt-live-1.2' && speechEagerness !== undefined)
            expect(wire).toHaveProperty('session.speech_eagerness', speechEagerness);
          else expect(wire).not.toHaveProperty('session.speech_eagerness');
          expect(wire).not.toHaveProperty('session.video');
          expect(gptDelegationUpdateSupported(model, transport)).toBe(true);
          const priceVersion = model === 'gpt-live-1.2' ? '2026-12-19' : '2026-12-11';
          expect(f.selection.resolved.billing).toMatchObject({
            usageEstimateKnown: true,
            usageUsdPerMinute: 0.05,
            usdPerMinute: 0.05,
            priceVersion,
          });
          f.peer.receive({ type: 'session.usage.updated', usage: { seconds: 60 } });
          expect(f.events.at(-1)).toMatchObject({ type: 'usage', seconds: 60, priceVersion });
          f.peer.receive({ type: 'session.closed', usage: { seconds: 61 } });
          expect(f.events.filter((event) => event.type === 'usage').at(-1)).toMatchObject({
            seconds: 61,
            priceVersion,
            final: true,
          });
        } finally {
          f.close();
        }
      });
    }
  }
}

test('only an unset model uses the new default, explicit models remain selected', () => {
  const modelField = gptDescriptor.settings.find(({ key }) => key === 'model')!;
  expect(modelField.default).toBe('gpt-live-1.2');
  for (const model of [undefined, 'gpt-live-1.1', 'gpt-live-1']) {
    const f = liveFixture('gpt-live', {
      responsesModel: 'gpt-6-luna',
      ...(model ? { model } : {}),
    });
    try {
      expect(f.selection.resolved.connection.model).toBe(model ?? 'gpt-live-1.2');
    } finally {
      f.close();
    }
  }
});

test('invalid eagerness fails before connection and direct 1.1 options never leak the field', () => {
  expect(() =>
    liveFixture('gpt-live', {
      model: 'gpt-live-1.2',
      responsesModel: 'gpt-6-luna',
      speechEagerness: 'eager',
    }),
  ).toThrow('Invalid adapter setting: speechEagerness');
  expect(() => gptConnectionOptions({ speechEagerness: 'eager' })).toThrow(
    'Invalid Live connection options',
  );
  const input = {
    model: 'gpt-live-1.1',
    providerGen: 1,
    instructions: profileText('Prompt'),
    history: [],
    options: { backendModel: 'gpt-6-luna', speechEagerness: 'high' },
  };
  expect(startup(input)).not.toHaveProperty('session.speech_eagerness');
  const inherited = (value: string | undefined) =>
    recordingConfiguration('websocket', {
      ...input,
      model: 'gpt-live-1.2',
      options: { backendModel: 'gpt-6-luna', ...(value ? { speechEagerness: value } : {}) },
    }).inherited;
  expect(inherited('high')).toHaveProperty('speechEagerness', 'high');
  expect(inherited(undefined).speechEagerness).toBeUndefined();
});

for (const listed of [true, false]) {
  test(`catalog with 1.2 ${listed ? 'present' : 'absent'} retains available legacy models`, async () => {
    const ids = [...(listed ? ['gpt-live-1.2'] : []), 'gpt-live-1.1', 'gpt-live-1', 'gpt-future'];
    expect(
      await listGptLiveModels({
        secret: () => () => 'fixture',
        get: () => Promise.resolve({ data: ids.map((id) => ({ id })) }),
      }),
    ).toEqual(ids.slice(0, -1));
  });
}

test('documented voice metadata is optional and keeps unknown legacy metadata absent', () => {
  const voices = gptDescriptor.settings.find(({ key }) => key === 'voice')!.options!;
  expect(voices).toHaveLength(48);
  for (const value of ['nuri', 'juni', 'flitz'])
    expect(voices.find((voice) => voice.value === value)).toMatchObject({ language: 'de' });
  expect(voices.find((voice) => voice.value === 'aabha')).toMatchObject({
    language: 'en',
    accent: 'Indian',
  });
  for (const value of ['marin', 'cedar']) {
    expect(voices.find((voice) => voice.value === value)).not.toHaveProperty('language');
    expect(voices.find((voice) => voice.value === value)).not.toHaveProperty('accent');
  }
  expect(voices.find((voice) => voice.value === 'nuri')).not.toHaveProperty('accent');
});

for (const [status, code, errorType] of [
  [404, 'model_not_found', 'invalid_request_error'],
  [401, 'invalid_api_key', 'authentication_error'],
] as const) {
  const advice =
    'OpenAI rejected the call. Check Settings > API keys. If your account has no access to GPT-Live 1.2, select GPT-Live 1.1 in Settings > Models.';
  test(`WebSocket rejection ${status} gives conditional advice without a fallback`, async () => {
    const f = liveFixture('gpt-live', {
      model: 'gpt-live-1.2',
      transport: 'websocket',
      responsesModel: 'gpt-6-luna',
    });
    try {
      f.connect(7);
      await Promise.resolve();
      f.peer.receive({ type: 'error', error: { type: errorType, code, message: 'Rejected' } });
      expect(f.events.at(-1)).toMatchObject({
        type: 'error',
        code: 'provider_rejected',
        message: advice,
        providerStatus: code,
      });
      expect(f.peer.sockets).toHaveLength(1);
    } finally {
      f.close();
    }
  });
  test(`WebRTC rejection ${status} gives conditional advice without a fallback`, () => {
    let requests = 0;
    const provider = gptWebRtcProvider(
      {
        http: () => {
          requests++;
          return Promise.resolve({ status, json: () => Promise.resolve({ error: { code } }) });
        },
        socket: () => {
          throw new Error('Rejected sessions have no sideband');
        },
        scheduler: { after: () => () => {} },
      },
      { header: 'Authorization', secret: () => 'fixture' },
    );
    expect(provider.create({ model: 'gpt-live-1.2' }, sdpOffer)).rejects.toThrow(advice);
    expect(requests).toBe(1);
  });
}

for (const model of ['gpt-live-1.2', 'gpt-live-1.1']) {
  for (const phase of ['connect', 'event']) {
    test(`${model} ${phase} rejection preserves the user-facing selection advice`, () => {
      const f = relayFixture({
        live: {
          adapter: 'gpt-live',
          adapters: { 'gpt-live': { model, responsesModel: 'gpt-6-luna', transport: 'websocket' } },
        },
      });
      try {
        if (phase === 'connect')
          f.live.connect = () => {
            throw new LiveConnectionRejected(gptCallRejectedMessage);
          };
        const c = f.client();
        f.hello(c);
        if (phase === 'event')
          f.emit({
            type: 'error',
            providerGen: f.state().providerGen,
            code: 'provider_rejected',
            message: gptCallRejectedMessage,
          });
        const terminal = c.controls().at(-1);
        expect(terminal).toMatchObject({ reason: 'provider_unavailable' });
        if (model === 'gpt-live-1.2') expect(terminal?.message).toContain('select GPT-Live 1.1');
        else expect(terminal?.message).toBeUndefined();
        expect(f.inputs.length).toBe(phase === 'connect' ? 0 : 1);
      } finally {
        f.done();
      }
    });
  }
}

test('a silent success still tells the voice model that the request is settled', async () => {
  const settled = 'Done, nothing to say.';
  const session = async (delegation: 'client' | 'responses') => {
    const f = liveFixture('gpt-live', {
      model: 'gpt-live-1.2',
      transport: 'websocket',
      delegation,
      responsesModel: 'gpt-6-luna',
    });
    try {
      f.connect(7);
      await Promise.resolve();
      return (JSON.parse(f.peer.sent[0]!) as ReturnType<typeof startup>).session;
    } finally {
      f.close();
    }
  };
  const both = await session('responses');
  expect(both.instructions).toContain(settled);
  expect(both.instructions).not.toContain('must never be empty');
  expect(JSON.stringify(both.delegation)).toContain('must never be empty');
  expect(JSON.stringify(await session('client'))).not.toContain(settled);
  // A recording from before the note must not continue without it.
  const input = { model: 'gpt-live-1.2', options: { delegation: 'responses' } };
  const { inherited } = recordingConfiguration('websocket', input as unknown as LiveConnect);
  expect(inherited).toMatchObject({ note: expect.stringContaining(settled) as string });
});
