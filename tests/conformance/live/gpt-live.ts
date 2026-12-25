import { verifyBackendModels, verifyClientUpdate } from './gpt-reasoning';
import { expect } from 'bun:test';
import { profileText } from '@ovh/core';
import type { LiveCase, LiveFixture, LiveProbe } from '../live';
import { longMaterial, sdpOffer } from '../live';
import { fitsAppend } from '../../../packages/live/src/gpt-injection';
import { turns } from '../../builtin-helper';
import { typedHandoffNote } from '../../../packages/live/src/protocol';
import type {
  GptLiveOptions,
  GptResponsesOptions,
} from '../../../packages/live/src/generated/provider-contracts';

const hostedTools = [
  { type: 'file_search' },
  { type: 'code_interpreter' },
  { type: 'image_generation' },
] satisfies NonNullable<GptResponsesOptions['hostedTools']>;
const responses = {
  parallel_tool_calls: true,
  max_output_tokens: 3072,
  service_tier: 'auto',
  reasoning: { effort: 'max', summary: 'concise' },
  text: { verbosity: 'high' },
  tool_choice: { type: 'function', name: 'read' },
  hostedTools,
} satisfies GptResponsesOptions;

const delegationCases = [
  { delegation: 'responses', variant: 'default' },
  { delegation: 'responses', variant: 'configured' },
  { delegation: 'responses', variant: 'off' },
  { delegation: 'client', variant: 'default' },
] as const;

const providerOptions = {
  default: { responses: { hostedTools } },
  configured: {
    store: true,
    safety_identifier: 'fixture-owner',
    acknowledgement_delay_ms: 100,
    functionStrict: true,
    responses,
  },
  off: {
    store: false,
    functionStrict: false,
    acknowledgement_delay_ms: 0,
    responses: {
      hostedTools,
      parallel_tool_calls: false,
      tool_choice: 'none',
      reasoning: { effort: 'none' },
    },
  },
} satisfies Record<string, GptLiveOptions>;

export const gptCases: LiveCase[] = ['gpt-live-1.1', 'gpt-live-1.2', 'gpt-live-1'].flatMap(
  (model) =>
    delegationCases.map(({ delegation, variant }): LiveCase => ({
      settings: {
        model,
        delegation,
        ...(variant === 'configured' ? { voice: 'nuri', wakeThreshold: 0 } : {}),
        responsesModel: 'gpt-6-luna',
        ...(delegation === 'responses' ? { options: providerOptions[variant] } : {}),
      },
      ready(peer) {
        peer.receive({ type: 'session.started' });
      },
      acknowledge(peer, part) {
        peer.receive({
          type:
            part['type'] === 'session.commentary.append'
              ? 'session.commentary.appended'
              : 'session.thinking.appended',
          client_event_id: part['event_id'],
        });
      },
      async exercise(f, probe) {
        await verifyWire(f, probe, variant === 'configured');
        await probe('typed-input', () => verifyTypedInput(f, delegation));
        await probe('interruption:local', () => {
          expect(f.selection.resolved.interruptionSource).toBe('local');
          expect(f.selection.resolved.localDetector.startThreshold).toBe(0.65);
          const offset = f.peer.sent.length;
          f.live.cancelResponse();
          expect(f.peer.sent).toHaveLength(offset);
          expect(f.live.steer?.(profileText('Keep the current result.'))).toBe(true);
          expect(fitsAppend(appendContent(f.peer.sent.at(-1)!))).toBe(true);
          expect(JSON.parse(f.peer.sent.at(-1)!) as object).toMatchObject({
            type: 'session.instructions.append',
            content: 'Keep the current result.',
            delegation_id: null,
          });
        });
        await probe('tools:' + delegation, () => {
          const startup = startupRequest(f);
          expect(startup).toMatchObject({
            session: {
              delegation:
                delegation === 'client'
                  ? { type: 'client' }
                  : {
                      type: 'responses',
                      responses: { model: 'gpt-6-luna' },
                    },
            },
          });
          if (delegation === 'responses') {
            expect(wireTools(startup)[0]).toMatchObject({ type: 'function', name: 'read' });
          }
          return delegation === 'client' ? clientTool(f) : responsesTool(f);
        });
        if (delegation === 'responses') {
          await probe('responses-options:' + variant, () =>
            verifyOptions(startupRequest(f), variant),
          );
          await probe('responses-options:invalid', () => verifyInvalidOptions(f));
          await probe('hosted:web_search', () => hostedSearch(f));
        }
        if (delegation === 'responses')
          for (const { type } of hostedTools)
            await probe('hosted:' + type, () => {
              verifyHostedTool(f, type);
            });
        if (delegation === 'responses' && variant === 'configured')
          await verifyBackendModels(f, probe);
        if (delegation === 'client') await verifyClientUpdate(f);
        finishUsage(f);
        await probe('fork', () => verifyFork(f, delegation));
      },
    })),
);

/** Responses delegation gets typed words as a backend message with its own run. */
function verifyBackendInput(frames: object[], input: object): void {
  expect(frames).toMatchObject([
    {
      type: 'response.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: JSON.stringify({ external: input }) }],
      },
    },
    { type: 'response.create' },
  ]);
}

function verifyTypedInput(f: LiveFixture, delegation: 'responses' | 'client'): void {
  const { peer, live, events } = f;
  const idleReply = profileText('Answer aloud.');
  peer.receive({
    type: 'session.output_transcript.delta',
    delta: 'A story begins.',
    start_ms: 10,
    end_ms: 20,
  });
  const offset = peer.sent.length;
  const input = f.envelope('What does a watchmaker do? '.repeat(400));
  expect(live.sendText?.(input, idleReply)).toBe(true);
  const frames = peer.sent.slice(offset).map(
    (frame) =>
      JSON.parse(frame) as {
        content: string;
        event_id: string;
      },
  );
  const reply = delegation === 'client' ? idleReply : typedHandoffNote;
  if (delegation === 'responses') verifyBackendInput(frames.splice(0, 2), input);
  const instruction = frames.pop()!;
  expect(instruction).toMatchObject({
    type: 'session.instructions.append',
    delegation_id: null,
  });
  expect(instruction.content).toContain('Stop your previous reply');
  expect(instruction.content).toEndWith(reply);
  expect(instruction.content).not.toContain('watchmaker');
  expect(frames.length).toBeGreaterThan(1);
  expect([...frames, instruction].every(({ content }) => fitsAppend(content))).toBe(true);
  expect(
    frames
      .map((frame) => {
        expect(frame).toMatchObject({ type: 'session.thinking.append', delegation_id: null });
        return (JSON.parse(frame.content) as { external: typeof input }).external.text;
      })
      .join(''),
  ).toBe(input.text);
  const eventOffset = events.length;
  for (const frame of frames)
    peer.receive({ type: 'session.thinking.appended', client_event_id: frame.event_id });
  expect(events).toHaveLength(eventOffset);
  peer.receive({ type: 'session.instructions.appended', client_event_id: instruction.event_id });
  expect(events.slice(eventOffset)).toEqual([
    { type: 'injectAck', providerGen: 7, id: input.id, mode: 'silent' },
  ]);
  peer.advance(1000);
  expect(live.sendText?.(f.envelope('What time is it?'), idleReply)).toBe(true);
  expect(JSON.parse(peer.sent.at(-1)!) as object).toMatchObject({
    type: 'session.instructions.append',
    content: reply,
  });
  for (const raw of peer.sent.slice(-2)) {
    const frame = JSON.parse(raw) as { type: string; event_id: string };
    peer.receive({
      type:
        frame.type === 'session.thinking.append'
          ? 'session.thinking.appended'
          : 'session.instructions.appended',
      client_event_id: frame.event_id,
    });
  }
}

async function verifyFork(f: LiveFixture, delegation: 'responses' | 'client'): Promise<void> {
  const { peer, live } = f;
  const source = 'stored/source';
  const context = f.envelope('History added while away.');
  const lifecycle: unknown[] = [];
  f.connect(
    70,
    {
      source: { id: source, context, contextTokens: 2000 },
      started: (id, forked) => lifecycle.push({ id, forked }),
      acknowledged: (id) => lifecycle.push(id),
      finished: (confirmed) => lifecycle.push(confirmed),
    },
    [{ role: 'user', text: 'Already in the recording.' }],
  );
  const session =
    delegation === 'responses'
      ? {
          store: true,
          delegation: {
            type: 'responses',
            responses: {
              model: 'gpt-6-luna',
            },
          },
        }
      : { store: true };
  expect(await live.negotiate!(sdpOffer)).toBe('answer');
  expect(peer.requests.at(-1)).toMatchObject({
    url: 'https://api.openai.com/v1/live/sessions/stored%2Fsource/fork',
    body: {
      transport: { type: 'webrtc', sdp: sdpOffer },
      session: { ...session, client: { data_channel: { allowed_client_events: [] } } },
    },
  });
  expect(peer.requests.at(-1)?.body).not.toHaveProperty('session.audio');
  expect(peer.urls.at(-1)).toBe('wss://api.openai.com/v1/live/sessions/provider-child/attach');
  const wire = peer.requests.at(-1)!.body;
  for (const field of ['model', 'instructions', 'input'])
    expect(wire).not.toHaveProperty('session.' + field);
  if (delegation !== 'responses') expect(wire).not.toHaveProperty('session.delegation');
  else expect(wireTools(wire)).toMatchObject([{ name: 'read' }, ...wireTools(wire).slice(1)]);
  const append = JSON.parse(peer.sent.at(-1)!) as { event_id: string; content: string };
  expect(append).toMatchObject({ type: 'session.thinking.append' });
  expect(JSON.parse(append.content)).toEqual({ external: context });
  expect(f.events.some((event) => event.type === 'ready' && event.providerGen === 70)).toBe(true);
  expect(lifecycle).toEqual([{ id: 'provider-child', forked: true }]);
  peer.receive({ type: 'session.thinking.appended', client_event_id: append.event_id });
  live.close();
  peer.receive({
    type: 'session.closed',
    session: { id: 'provider-child', store: true },
    reason: 'close_requested',
  });
  expect(lifecycle).toEqual([{ id: 'provider-child', forked: true }, context.id, true]);
}

function verifyOptions(startup: object, variant: keyof typeof providerOptions) {
  if (variant === 'configured') {
    const { hostedTools, ...fields } = responses;
    expect(startup).toMatchObject({
      session: {
        store: true,
        safety_identifier: 'fixture-owner',
        delegation: { acknowledgement_delay_ms: 100, responses: fields },
      },
    });
    expect(wireTools(startup)[0]).toMatchObject({ type: 'function', name: 'read', strict: true });
    for (const tool of hostedTools) expect(wireTools(startup)).toContainEqual(tool);
    return;
  }
  expect(startup).not.toHaveProperty('session.safety_identifier');
  if (variant === 'off') {
    expect(startup).toMatchObject({
      session: {
        store: false,
        delegation: {
          acknowledgement_delay_ms: 0,
          responses: {
            parallel_tool_calls: false,
            tool_choice: 'none',
            reasoning: { effort: 'none' },
          },
        },
      },
    });
    expect(wireTools(startup)[0]).toMatchObject({ type: 'function', name: 'read', strict: false });
    return;
  }
  expect(startup).not.toHaveProperty('session.store');
  expect(startup).not.toHaveProperty('session.delegation.acknowledgement_delay_ms');
  expect(wireTools(startup)[0]).not.toHaveProperty('strict');
  for (const key of Object.keys(responses).filter((key) => key !== 'hostedTools'))
    expect(startup).not.toHaveProperty('session.delegation.responses.' + key);
}

function verifyInvalidOptions(f: LiveFixture) {
  const { profile, peer } = f;
  const settings = profile.live.adapters?.['gpt-live'];
  const settingsWith = (options: Record<string, import('@ovh/core/contracts').JsonValue>) => ({
    ...profile,
    live: { adapter: 'gpt-live', adapters: { 'gpt-live': { ...settings, options } } },
  });
  const calls = peer.sockets.length + peer.requests.length;
  expect(() => f.registry.resolveLive(settingsWith({ store: 'false' }))).toThrow(
    'Invalid Live adapter options',
  );
  expect(() => f.registry.resolveLive(settingsWith({ acknowledgement_delay_ms: 801 }))).toThrow(
    'Invalid Live adapter options',
  );
  expect(() =>
    f.registry.resolveLive(settingsWith({ responses: { reasoning: { effort: 'minimal' } } })),
  ).toThrow('Invalid Live adapter options');
  expect(peer.sockets.length + peer.requests.length).toBe(calls);
}

function wireTools(startup: object): object[] {
  return (startup as { session: { delegation: { responses: { tools: object[] } } } }).session
    .delegation.responses.tools;
}

function verifyHostedTool(f: LiveFixture, type: string) {
  const { peer, events } = f;
  expect(wireTools(startupRequest(f))).toContainEqual({ type });
  peer.receive({
    type: 'response.event',
    delegation_id: 'delegation',
    event: {
      type: 'response.output_item.done',
      response_id: 'hosted-response',
      item: { type: type + '_call', id: 'tool-' + type },
    },
  });
  expect(events.at(-1)).toMatchObject({ type: 'hostedToolResult', name: type });
}

function startupRequest({ peer }: LiveFixture): object {
  return peer.requests[0]!.body;
}

async function verifyWire(f: LiveFixture, probe: LiveProbe, configured: boolean) {
  const { peer } = f;
  const startup = startupRequest(f);
  const model = f.selection.resolved.connection.model;
  await probe('model:' + model, () => {
    expect(startup).toMatchObject({
      session: {
        model,
        instructions: expect.stringContaining('Fixture prompt.') as string,
      },
    });
  });
  await probe('audio-options:' + (configured ? 'configured' : 'default'), () => {
    if (configured) {
      expect(startup).toHaveProperty('session.audio.output.voice', 'nuri');
      expect(startup).toHaveProperty('session.wake_policy', { type: 'speech', vad_threshold: 0 });
    } else {
      expect(startup).not.toHaveProperty('session.audio');
      expect(startup).not.toHaveProperty('session.wake_policy');
    }
  });
  await probe('audio', () => verifyAudio(f, startup));
  expect(peer.requests[0]?.url).toBe('https://api.openai.com/v1/live/sessions');
  expect(peer.urls[0]).toBe('wss://api.openai.com/v1/live/sessions/provider-session/attach');
}

/** Media stays between the browser and the provider. The sideband only shows output activity. */
function verifyAudio(f: LiveFixture, startup: object) {
  const { peer } = f;
  expect(startup).toMatchObject({ transport: { type: 'webrtc', sdp: sdpOffer } });
  expect(startup).not.toHaveProperty('session.idle_timeout_s');
  const before = f.events.length;
  peer.receive({ type: 'session.output_audio.delta', delta: btoa('4\x12'.repeat(6)) });
  peer.receive({ type: 'session.output_audio.delta', delta: '' });
  expect(f.events.slice(before).filter(({ type }) => type !== 'providerEvent')).toEqual([
    { type: 'outputActivity', providerGen: 7, observation: 'observed' },
  ]);
}

async function clientTool(f: LiveFixture) {
  const { peer } = f;
  peer.receive({
    type: 'session.input_transcript.delta',
    delta: 'Read the example.',
    start_ms: 0,
    end_ms: 100,
  });
  const request = {
    type: 'session.delegation.created',
    delegation: { id: 'delegation', target: 'client' },
    offset_ms: 1000,
  };
  peer.receive(request);
  peer.receive(request);
  peer.advance(600);
  await turns();
  const [call] = verifySingleTool(f);
  const offset = peer.sent.length;
  f.live.submitToolResult(call!.callId, f.envelope(longMaterial), 7);
  peer.advance(600);
  await turns();
  const frames = peer.sent.slice(offset);
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.every((frame) => fitsAppend(appendContent(frame)))).toBe(true);
  const restored = frames
    .map((frame) => {
      const content = appendContent(frame);
      return (JSON.parse(content) as { external: { text: string } }).external.text;
    })
    .join('');
  expect(JSON.parse(restored)).toMatchObject({ results: [{ text: longMaterial }] });
  f.live.submitToolResult(call!.callId, f.envelope('Duplicate'), 7);
  expect(peer.sent.slice(offset)).toEqual(frames);
}

function appendContent(frame: string): string {
  return (JSON.parse(frame) as { content: string }).content;
}

function responsesTool(f: LiveFixture) {
  const request = {
    type: 'response.event',
    delegation_id: 'delegation',
    event: {
      type: 'response.output_item.done',
      response_id: 'response',
      item: { type: 'function_call', call_id: 'call', name: 'read', arguments: '{}' },
    },
  };
  f.peer.receive(request);
  f.peer.receive(request);
  f.peer.receive({
    type: 'response.event',
    delegation_id: 'delegation',
    event: { type: 'response.completed', response: { id: 'response' } },
  });
  const [call] = verifySingleTool(f);
  const offset = f.peer.sent.length;
  f.live.submitToolResult(call!.callId, f.envelope('Result'), 7);
  f.live.submitToolResult(call!.callId, f.envelope('Duplicate'), 7);
  expect(f.peer.sent.slice(offset).map((payload) => JSON.parse(payload) as object)).toMatchObject([
    {
      type: 'response.item.create',
      item: {
        type: 'function_call_output',
        call_id: 'call',
        output: JSON.stringify({ external: f.envelope('Result') }),
      },
    },
    { type: 'response.create' },
  ]);
}

function hostedSearch(f: LiveFixture) {
  const { peer } = f;
  const startup = startupRequest(f);
  expect(wireTools(startup)).toContainEqual({ type: 'web_search' });
  peer.receive({
    type: 'response.event',
    delegation_id: 'delegation',
    event: {
      type: 'response.output_item.done',
      response_id: 'response',
      item: { type: 'web_search_call', id: 'search' },
    },
  });
  expect(f.events.at(-1)).toMatchObject({
    type: 'hostedToolResult',
    id: 'search',
    name: 'web_search',
  });
}

function verifySingleTool(f: LiveFixture) {
  const calls = f.events.filter((event) => event.type === 'toolRequested');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ providerGen: 7, name: 'read' });
  const before = f.peer.sent.length;
  f.live.submitToolResult(calls[0]!.callId, f.envelope('Old generation'), 6);
  expect(f.peer.sent).toHaveLength(before);
  return calls;
}

function finishUsage(f: LiveFixture) {
  f.peer.receive({
    type: 'session.usage.updated',
    usage: { seconds: 4 },
    context_window: { usage_ratio: 0.8 },
  });
  expect(f.events.at(-1)).toMatchObject({
    type: 'usage',
    contextUsageRatio: 0.8,
    contextReading: { source: 'provider-measured', ratio: 0.8, limit: 128000 },
    seconds: 4,
  });
  f.peer.receive({ type: 'session.closed', usage: { seconds: 7 } });
  const observed = f.events.filter((event) => event.type === 'usage');
  expect(observed.at(-1)?.priceVersion).toBe(f.selection.resolved.billing?.priceVersion);
  expect(observed).toMatchObject([
    { reporting: 'cumulative', seconds: 4, estimate: false },
    {
      reporting: 'cumulative',
      seconds: 7,
      estimate: false,
      final: true,
    },
  ]);
}
