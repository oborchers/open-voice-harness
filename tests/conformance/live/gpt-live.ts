import { expect } from 'bun:test';
import { profileText } from '@ovh/core';
import type { LiveCase, LiveFixture } from '../live';
import { longMaterial } from '../live';
import { fitsAppend } from '../../../packages/live/src/gpt-injection';
import { turns } from '../../builtin-helper';

export const gptCases: LiveCase[] = (['websocket', 'webrtc'] as const).flatMap((transport) =>
  (['responses', 'client'] as const).map((delegation) => ({
    settings: { transport, delegation, responsesModel: 'fixture-responses' },
    ready(peer) {
      peer.receive({ type: 'session.started' });
    },
    acknowledge(peer, part) {
      peer.receive({ type: 'session.thinking.appended', client_event_id: part['event_id'] });
    },
    async exercise(f) {
      const startup = f.peer.requests[0] ?? (JSON.parse(f.peer.sent[0]!) as object);
      expect(startup).toMatchObject({ session: { delegation: { type: delegation } } });
      expect(f.selection.resolved.interruptionSource).toBe('local');
      expect(f.live.steer?.(profileText('Keep the current result.'))).toBe(true);
      expect(fitsAppend((JSON.parse(f.peer.sent.at(-1)!) as { content: string }).content)).toBe(
        true,
      );
      if (delegation === 'client') await clientTool(f);
      else responsesTool(f);
      finishUsage(f);
    },
  })),
);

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
  expect(
    frames.every((frame) => fitsAppend((JSON.parse(frame) as { content: string }).content)),
  ).toBe(true);
  const restored = frames
    .map((frame) => {
      const { content } = JSON.parse(frame) as { content: string };
      return (JSON.parse(content) as { external: { text: string } }).external.text;
    })
    .join('');
  expect(restored).toBe(longMaterial);
  f.live.submitToolResult(call!.callId, f.envelope('Duplicate'), 7);
  expect(peer.sent.slice(offset)).toEqual(frames);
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
    { type: 'response.item.create', item: { call_id: 'call' } },
  ]);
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
