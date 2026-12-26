import { expect } from 'bun:test';
import { longMaterial, sdpOffer, type LiveCase, type LiveFixture } from '../live';

// Google rejects manual detection over WebRTC, so provider detection cannot be switched off.
const detectionCases = [
  { variant: 'default', settings: {}, detection: undefined },
  {
    variant: 'configured',
    settings: {
      voice: 'Kore',
      startSensitivity: 'high',
      endSensitivity: 'low',
      prefixPaddingMs: 0,
      silenceDurationMs: 275,
    },
    detection: {
      start_of_speech_sensitivity: 'high',
      end_of_speech_sensitivity: 'low',
      prefix_padding_ms: 0,
      silence_duration_ms: 275,
    },
  },
] as const;

/** Data channel messages as Google sends them. */
const connected = { event_type: 'interaction.connected' };
const interrupted = { event_type: 'output.interrupted' };
const status = (value: string, usage?: object) => ({
  interaction_id: 'v1_fixture',
  status: value,
  ...(usage ? { usage } : {}),
  event_type: 'interaction.status_update',
});

function connection(f: LiveFixture): number {
  const offers = f.events.flatMap((event) =>
    event.type === 'rtc.offer_requested' ? [event.channel!.connection] : [],
  );
  return offers.at(-1)!;
}

function receive(f: LiveFixture, event: object, from = connection(f)) {
  f.live.providerEvent!(from, JSON.stringify(event), false);
}

/** The messages the page sends to Google, from the given adapter event on. */
function commands(f: LiveFixture, from = 0) {
  return f.events
    .slice(from)
    .flatMap((event) =>
      event.type === 'rtc.command' && event.data !== undefined
        ? [JSON.parse(event.data) as object]
        : [],
    );
}

export const geminiCases: LiveCase[] = detectionCases.map(({ variant, settings, detection }) => ({
  settings,
  ready(_peer, f) {
    receive(f, connected);
  },
  stale(f) {
    receive(f, interrupted, connection(f) - 1);
  },
  endpoint(peer) {
    const paths = peer.requests.map(({ url }) =>
      new URL(url).pathname.replace('provider-interaction', '{id}'),
    );
    return [...new Set(paths)].map((path) => '`' + path + '`').join(' and ');
  },
  observeInjection(f) {
    const offset = f.events.length;
    f.peer.advance(0);
    // Nothing goes out before the caller has heard the ready tone.
    expect(commands(f, offset)).toEqual([]);
    f.live.readyToneEnded!();
    f.peer.advance(0);
    expect(commands(f, offset)).toEqual([
      {
        event_type: 'input',
        content: [{ type: 'text', text: JSON.stringify({ external: f.envelope(longMaterial) }) }],
        mode: 'silent',
      },
    ]);
    expect(f.events.at(-1)).toEqual({
      type: 'injectSent',
      providerGen: 7,
      ids: ['large_context'],
      mode: 'silent',
    });
  },
  async exercise(f, probe) {
    const { peer, events } = f;
    const setup = peer.requests[0]!.body;
    await probe('model:gemini-live-1', () => {
      expect(peer.requests[0]!.url).toBe(
        'https://generativelanguage.googleapis.com/v1beta/interactions',
      );
      expect(setup).toMatchObject({
        model: 'gemini-live-1',
        store: false,
        system_instruction: 'Fixture prompt.',
      });
    });
    await probe('context:compression', () => {
      // Google compresses on its server. The request leaves that default in place.
      expect(f.selection.descriptor.context.compression).toBe(true);
      expect(Object.keys(setup)).toEqual(
        expect.arrayContaining(['model', 'store', 'system_instruction', 'tools']) as string[],
      );
      expect(JSON.stringify(setup)).not.toContain('compression');
    });
    await probe('tools:native', () => verifyNativeTools(f, setup));
    await probe('audio', () => verifyAudio(f));
    await probe('interruption:provider', () => {
      expect(f.selection.resolved.interruptionSource).toBe('provider');
      receive(f, interrupted);
      expect(events.at(-1)).toMatchObject({ type: 'outputInterrupted', observation: 'observed' });
    });
    await probe('speech-detection:' + variant, () => {
      if (detection === undefined) expect(setup).not.toHaveProperty('generation_config');
      else
        expect(setup).toHaveProperty('generation_config', {
          speech_config: [{ voice: 'Kore' }],
          audio_config: detection,
        });
    });
    await probe('speech-detection:invalid', () => verifyInvalidDetection(f));
    receive(
      f,
      status('in_progress', {
        total_tokens: 147,
        total_input_tokens: 100,
        input_tokens_by_modality: [{ modality: 'text', tokens: 60 }],
        total_output_tokens: 40,
        output_tokens_by_modality: [{ modality: 'text', tokens: 10 }],
        total_thought_tokens: 7,
      }),
    );
    verifyUsage(f);
    await probe('resume', () => verifyReconnection(f));
  },
}));

function verifyInvalidDetection(f: LiveFixture): void {
  const resolve = (values: Record<string, string | number>) => () =>
    f.registry.resolveLive({
      ...f.profile,
      live: { adapter: 'gemini-live', adapters: { 'gemini-live': values } },
    });
  expect(resolve({ prefixPaddingMs: -1 })).toThrow('Invalid adapter setting: prefixPaddingMs');
  expect(resolve({ interruptionSource: 'local' })).toThrow(
    'Delete the line "interruptionSource = ..." from [profile.live.adapters.gemini-live]',
  );
  expect(f.peer.requests).toHaveLength(2);
}

async function verifyReconnection(f: LiveFixture): Promise<void> {
  const { peer, events, live } = f;
  const offset = events.length;
  receive(f, { event_type: 'interaction.requires_reconnection' });
  expect(commands(f, offset)).toEqual([{ event_type: 'interaction.disconnect' }]);
  expect(events.at(-1)).toMatchObject({ type: 'rtc.offer_requested', providerGen: 7 });
  expect(await live.negotiate!(sdpOffer)).toBe('answer');
  // The new peer takes over the same interaction.
  expect(peer.requests.map(({ url }) => url.split('/v1beta')[1])).toEqual([
    '/interactions',
    '/interactions/provider-interaction:webrtc',
    '/interactions/provider-interaction:webrtc',
  ]);
  receive(f, connected);
  expect(events.at(-1)).toMatchObject({ type: 'ready', providerGen: 7 });
  expect(events.some(({ type }) => type === 'closed')).toBe(false);
  expect(live.sendText?.(f.envelope('New user turn.'))).toBe(true);
}

function verifyNativeTools(f: LiveFixture, setup: object) {
  expect(f.live.capabilities.toolMode).toBe('native');
  expect(setup).toMatchObject({
    tools: [
      { type: 'function', name: 'read', description: 'Read', parameters: { type: 'object' } },
    ],
  });
  const { live, events } = f;
  const call = (id: string, item: number) =>
    receive(f, {
      call_id: id,
      name: 'read',
      arguments: { item },
      event_type: 'function_call',
    });
  call('first', 1);
  call('second', 2);
  call('repeat', 1);
  receive(f, status('requires_action'));
  f.peer.advance(150);
  expect(events.filter(({ type }) => type === 'toolRequested')).toMatchObject([
    { providerGen: 7, callId: 'first', name: 'read', responseId: 'gemini_7_0' },
    { providerGen: 7, callId: 'second', name: 'read', responseId: 'gemini_7_0' },
  ]);
  const result = f.envelope('{"status":"succeeded","result":"ok"}');
  const offset = events.length;
  live.submitToolResult('first', result, 7);
  const answer = (id: string) => ({
    event_type: 'function_result',
    call_id: id,
    name: 'read',
    is_error: false,
    result: { status: 'succeeded', result: 'ok', id: result.id, source: result.source },
  });
  expect(commands(f, offset)).toMatchObject([answer('first'), answer('repeat')]);
  live.submitToolResult('second', result, 7);
  expect(commands(f, offset)).toMatchObject([answer('first'), answer('repeat'), answer('second')]);
}

function verifyUsage(f: LiveFixture) {
  expect(f.events.at(-1)).toMatchObject({
    type: 'usage',
    providerGen: 7,
    reporting: 'delta',
    estimate: true,
    priceVersion: f.selection.descriptor.usage.pricing!.version,
    tokens: { input: { text: 60, audio: 0 }, output: { text: 10, audio: 0 }, thoughts: 7 },
    inputTokens: 100,
    outputTokens: 47,
    estimatedUsd: 0.0001215,
    pricingGap: 'token_pricing_incomplete',
  });
  expect(f.events.at(-1)).not.toHaveProperty('final');
}

function verifyAudio(f: LiveFixture) {
  const { peer, live } = f;
  // Audio travels on the peer. The server sends the offer and no sound.
  expect(peer.requests[1]!.body).toEqual({ offer_sdp: sdpOffer });
  expect(live.sendAudio({ header: { providerGen: 7 }, samples: new Int16Array(4) } as never)).toBe(
    false,
  );
  expect(peer.sent).toEqual([]);
  const offset = f.events.length;
  const input = f.envelope('Typed user input.');
  expect(live.sendText?.(input)).toBe(true);
  expect(commands(f, offset)).toEqual([
    { event_type: 'input', content: [{ type: 'text', text: input.text }] },
  ]);
}
