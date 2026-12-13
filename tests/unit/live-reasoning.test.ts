import { expect, test } from 'bun:test';
import type { LiveFixture } from '../conformance/live';
import { liveFixture, sdpOffer } from '../conformance/live';
import { accept, outgoing, reject, update } from '../conformance/live/gpt-reasoning';
import { invalidResponsesSettings } from '../fixtures/invalid-responses-settings';
import { responsesModels } from '../../packages/live/src/responses-models';

const luna = { model: 'gpt-6-luna', reasoningEffort: 'low' } as const;
const terra = { model: 'gpt-6.1-terra', reasoningEffort: 'high' } as const;
const configure = (transport: 'webrtc' | 'websocket', effort = 'low') =>
  liveFixture('gpt-live', {
    model: 'gpt-live-1.1',
    transport,
    responsesModel: luna.model,
    responsesEffort: effort,
    options: { responses: { reasoning: { effort: 'medium', summary: 'concise' } } },
  });

async function ready(fixture: LiveFixture, fork = false) {
  if (fixture.live.negotiate) {
    await fixture.live.negotiate(sdpOffer);
    return fixture.peer.requests.at(-1)!.body;
  }
  await Promise.resolve();
  const startup = JSON.parse(fixture.peer.sent.at(-1)!) as object;
  fixture.peer.receive({ type: 'session.started', session: { id: fork ? 'child' : 'live' } });
  return startup;
}

function expectSelection(payload: object, model: string, effort?: string) {
  expect(payload).toHaveProperty('session.delegation.responses.model', model);
  const field = 'session.delegation.responses.reasoning.effort';
  if (effort) expect(payload).toHaveProperty(field, effort);
  else expect(payload).not.toHaveProperty(field);
}

for (const transport of ['websocket', 'webrtc'] as const) {
  test(`${transport} defers while unavailable, updates the Live session, and carries the choice through rollover and fork`, async () => {
    const f = configure(transport);
    try {
      f.connect(1);
      const change = update(f, terra, 'opening');
      expect(f.peer.sent).toEqual([]);
      f.peer.advance(3000);
      expect(await change.status).toBe('pending');
      expectSelection(await ready(f), luna.model, luna.reasoningEffort);
      expect(outgoing(f, 'opening').session.delegation.responses).toEqual({
        model: terra.model,
        reasoning: { effort: terra.reasoningEffort, summary: 'concise' },
      });
      accept(f, 'opening');
      expect(change.reported.at(-1)?.status).toBe('applied');
      f.live.close('renewal');
      f.connect(2);
      expectSelection(await ready(f), terra.model, terra.reasoningEffort);

      const rejected = update(f, luna, 'rejected');
      reject(f, 'rejected');
      expect(await rejected.status).toBe('rejected');
      expect(rejected.reported.at(-1)).toMatchObject({
        previousModel: terra.model,
        message: 'Fixture rejected the backend settings.',
      });
      const late = update(f, luna, 'late');
      accept(f, 'late');
      expect(await late.status).toBe('applied');
      reject(f, 'late', true);
      expect(late.reported.at(-1)?.status).toBe('rejected');
      expect(late.reported.at(-1)).not.toHaveProperty('previousModel');
      expect(f.events.filter(({ type }) => type === 'error')).toEqual([]);

      f.live.close('renewal');
      f.connect(3, {
        source: { id: 'stored-id', context: f.envelope('Restore the call.'), contextTokens: 10 },
        started() {},
        acknowledged() {},
        finished() {},
      });
      expectSelection(await ready(f, true), terra.model, terra.reasoningEffort);
      expect(
        f.peer.urls.some((url) => url.includes('/stored-id/fork')) ||
          f.peer.requests.some(({ url }) => url.includes('/stored-id/fork')),
      ).toBe(true);
    } finally {
      f.close();
    }
  });

  test(`${transport} uses the provider default at startup and updates a known default explicitly`, async () => {
    const f = configure(transport, 'provider-default');
    try {
      f.connect(1);
      const startup = await ready(f);
      expectSelection(startup, luna.model);
      expect(startup).toHaveProperty('session.delegation.responses.reasoning.summary', 'concise');
      const unknown = update(f, { model: 'custom-responses' }, 'no_explicit_effort');
      expect(outgoing(f, 'no_explicit_effort').session.delegation.responses).toEqual({
        model: 'custom-responses',
        reasoning: { summary: 'concise' },
      });
      accept(f, 'no_explicit_effort');
      expect(await unknown.status).toBe('applied');
      const known = update(f, { model: terra.model }, 'known_default');
      expect(outgoing(f, 'known_default').session.delegation.responses.reasoning?.effort).toBe(
        'medium',
      );
      accept(f, 'known_default');
      expect(await known.status).toBe('applied');
      const sent = f.peer.sent.length;
      const deferred = update(f, { model: 'gpt-6.2-sol' }, 'unknown_default');
      expect(await deferred.status).toBe('next-call');
      expect(f.peer.sent).toHaveLength(sent);
      f.live.close('renewal');
      f.connect(2);
      expectSelection(await ready(f), terra.model);
    } finally {
      f.close();
    }
  });
}

test('WebRTC sends the pending update over the reattached sideband without restarting media', async () => {
  const f = configure('webrtc');
  try {
    f.connect(1);
    await ready(f);
    f.peer.sockets.at(-1)!.events.closed();
    const length = f.peer.sent.length;
    const change = update(f, terra, 'reattach');
    expect(f.peer.sent).toHaveLength(length);
    expect(change.reported.at(-1)?.status).toBe('pending');
    f.peer.advance(500);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(f.peer.sockets.length).toBe(2);
    expect(f.peer.requests.length).toBe(1);
    expect(outgoing(f, 'reattach').session.delegation.responses.model).toBe(terra.model);
    accept(f, 'reattach');
    expect(await change.status).toBe('applied');
    expect(f.events.filter(({ type }) => type === 'error')).toEqual([]);
  } finally {
    f.close();
  }
});

test('unsupported reasoning combinations fail before a provider starts', () => {
  for (const settings of invalidResponsesSettings)
    expect(() => liveFixture('gpt-live', { ...settings, model: 'gpt-live-1.1' })).toThrow();
});

test('the checked Responses model table matches the provider matrix', async () => {
  const doc = await Bun.file('docs/live-capabilities.md').text();
  const actual = doc.split('\n').filter((row) => row.startsWith('| `gpt-6'));
  const expected = responsesModels.map(
    ({ id, efforts, default: effort, label, source, checked }) =>
      `| \`${id}\` | ${efforts.join(', ')} | ${effort ? effort + ' ' : ''}| [${label}](${source}) | ${checked} |`,
  );
  expect(actual).toEqual(expected);
});
