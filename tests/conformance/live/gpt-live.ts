import { expect } from 'bun:test';
import { profileText } from '@ovh/core';
import type { LiveCase, LiveFixture, LiveProbe } from '../live';
import { longMaterial, sdpOffer } from '../live';
import { fitsAppend } from '../../../packages/live/src/gpt-injection';
import { turns } from '../../builtin-helper';

export const gptCases: LiveCase[] = (['websocket', 'webrtc'] as const).flatMap((transport) =>
  (['responses', 'client'] as const).map((delegation) => ({
    settings: { transport, delegation, responsesModel: 'fixture-responses' },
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
      await verifyWire(f, transport, probe);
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
                    responses: {
                      model: 'fixture-responses',
                      tools: [
                        { type: 'function', name: 'read', strict: true },
                        { type: 'web_search' },
                      ],
                    },
                  },
          },
        });
        return delegation === 'client' ? clientTool(f) : responsesTool(f);
      });
      if (delegation === 'responses') await probe('hosted:web_search', () => hostedSearch(f));
      finishUsage(f);
    },
  })),
);

function startupRequest({ peer }: LiveFixture): object {
  return peer.requests[0]?.body ?? (JSON.parse(peer.sent[0]!) as object);
}

async function verifyWire(f: LiveFixture, transport: 'websocket' | 'webrtc', probe: LiveProbe) {
  const { peer } = f;
  const startup = startupRequest(f);
  await probe('model:gpt-live-1.1', () => {
    expect(startup).toMatchObject({
      session: {
        model: 'gpt-live-1.1',
        instructions: 'Fixture prompt.',
        audio: { output: { voice: 'nuri' } },
      },
    });
  });
  await probe('audio', () => verifyAudio(f, transport, startup));
  if (transport === 'webrtc') {
    expect(peer.requests[0]?.url).toBe('https://api.openai.com/v1/live/sessions');
    expect(peer.urls[0]).toBe('wss://api.openai.com/v1/live/sessions/provider-session/attach');
  } else expect(peer.urls[0]).toBe('wss://api.openai.com/v1/live/sessions');
}

function verifyAudio(f: LiveFixture, transport: 'websocket' | 'webrtc', startup: object) {
  const { peer } = f;
  const audio = btoa('4\u0012'.repeat(6));
  if (transport === 'webrtc') {
    expect(startup).toMatchObject({
      transport: { type: 'webrtc', sdp: sdpOffer },
    });
    expect(startup).not.toHaveProperty('session.idle_timeout_s');
    expect(peer.sent.map((frame) => JSON.parse(frame) as object)).not.toContainEqual({
      type: 'session.input_audio.append',
      audio,
    });
  } else {
    expect(startup).toMatchObject({
      type: 'session.start',
      session: { audio: { format: { type: 'audio/pcm', rate: 24000 } } },
    });
    expect(JSON.parse(peer.sent[1]!) as object).toEqual({
      type: 'session.input_audio.append',
      audio,
    });
    const payload = '4\u0012'.repeat(24006);
    const packet = {
      header: {
        version: 1 as const,
        clientGen: 1,
        providerGen: 7,
        playbackEpoch: 0,
        segment: 0,
        position: 0,
        sampleRate: 24000 as const,
        samples: 24006,
      },
      samples: new Int16Array(24006).fill(0x1234),
    };
    expect(f.live.sendAudio(packet)).toBe(true);
    const appends = peer.sent.slice(-2).map((frame) => JSON.parse(frame) as { audio: string });
    expect(appends.map(({ audio }) => atob(audio).length)).toEqual([48000, 12]);
    expect(appends.map(({ audio }) => atob(audio)).join('')).toBe(payload);
    const before = f.events.length;
    peer.receive({ type: 'session.output_audio.delta', delta: btoa(payload) });
    const output = f.events.slice(before).filter((event) => event.type === 'audio');
    expect(output.map(({ position }) => position)).toEqual([0, 24000]);
    expect(output.map(({ audio }) => atob(audio)).join('')).toBe(payload);
  }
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
  const frames = peer.sent.slice(offset);
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.every((frame) => fitsAppend(appendContent(frame)))).toBe(true);
  const restored = frames
    .map((frame) => {
      const content = appendContent(frame);
      return (JSON.parse(content) as { external: { text: string } }).external.text;
    })
    .join('');
  expect(restored).toBe(longMaterial);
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
  ]);
}

function hostedSearch(f: LiveFixture) {
  const { peer } = f;
  const startup = startupRequest(f);
  expect(startup).toMatchObject({
    session: { delegation: { responses: { tools: [{ name: 'read' }, { type: 'web_search' }] } } },
  });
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
  expect(f.events.at(-1)).toMatchObject({ type: 'usage', contextUsageRatio: 0.8, seconds: 4 });
  f.peer.receive({ type: 'session.closed', usage: { seconds: 7 } });
  expect(f.events.filter((event) => event.type === 'usage')).toMatchObject([
    { reporting: 'cumulative', seconds: 4, estimate: false },
    {
      reporting: 'cumulative',
      seconds: 7,
      estimate: false,
      final: true,
      priceVersion: f.selection.descriptor.usage.pricing!.version,
    },
  ]);
}
