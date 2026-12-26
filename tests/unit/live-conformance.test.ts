import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import { countAppendTokens } from '../../packages/live/src/gpt-injection';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { conformLive, liveFixture, sdpOffer } from '../conformance/live';
import { requireLiveCapabilities } from '../conformance/live-capability-coverage';
import { matrixRows, verifyLiveMatrix } from '../conformance/live-matrix';
import { requireLiveConformance, suite } from '../conformance/live-suite';

const matrix = Bun.file('docs/live-capabilities.md');
const registry = liveRegistry();
const descriptors = registry.definitions.map(({ descriptor }) => descriptor);
registry.close();
test('every registered Live adapter supplies a conformance suite', () =>
  requireLiveConformance(descriptors.map(({ id }) => id)));

test('the Live capability matrix matches the registered descriptors', async () => {
  const markdown = await matrix.text();
  verifyLiveMatrix(markdown, descriptors, (id) => {
    const f = liveFixture(id, suite.get(id)![0]!.settings);
    try {
      return !!f.live.capabilities.audio;
    } finally {
      f.close();
    }
  });
});

test('GPT-Live counts repeated typed reply instructions against the context limit', async () => {
  const contextLimit = 2000;
  const f = liveFixture('gpt-live', {
    model: 'gpt-live-1.1',
    responsesModel: 'gpt-6-luna',
    contextLimit,
  });
  try {
    f.connect(7);
    await f.live.negotiate(sdpOffer);
    const { session } = f.peer.requests[0]!.body as { session: { [key: string]: unknown } };
    delete session['client'];
    const startupTokens = countAppendTokens(JSON.stringify({ type: 'session.start', session }));
    const input = f.envelope('What is the next step?');
    const reply = profileText('Answer clearly. '.repeat(30));
    let replyTokens = 0;
    let accepted = 0;
    for (let attempt = 0; attempt < 30; attempt++) {
      const before = f.peer.sent.length;
      if (!f.live.sendText?.(input, reply)) {
        expect(f.peer.sent).toHaveLength(before);
        break;
      }
      accepted++;
      // The backend gets its own message and run. The voice gets the text and a note.
      const [text, instruction] = voiceFrames(f.peer.sent.slice(before));
      replyTokens = countAppendTokens(instruction!.content);
      f.peer.receive({ type: 'session.thinking.appended', client_event_id: text!.event_id });
      f.peer.receive({
        type: 'session.instructions.appended',
        client_event_id: instruction!.event_id,
      });
    }
    const [text] = voiceFrames(f.peer.sent);
    const textTokens = countAppendTokens(text!.content);
    expect(accepted).toBeGreaterThan(10);
    expect(accepted).toBe(Math.floor((contextLimit - startupTokens) / (textTokens + replyTokens)));
    expect(f.events.at(-1)).toMatchObject({ type: 'contextOmitted', id: input.id });
  } finally {
    f.close();
  }
});

function voiceFrames(sent: string[]) {
  return sent
    .map((raw) => JSON.parse(raw) as { type: string; content: string; event_id: string })
    .filter(({ type }) => type.endsWith('.append'));
}

for (const descriptor of descriptors) {
  test(descriptor.id + ' conforms on every declared model and capability', async () => {
    const verified = [];
    for (const scenario of suite.get(descriptor.id) ?? []) {
      try {
        verified.push(await conformLive(descriptor.id, scenario));
      } catch (cause) {
        throw new Error('Live conformance failed with ' + JSON.stringify(scenario.settings), {
          cause,
        });
      }
    }
    requireLiveCapabilities(descriptor, verified);
    const endpoint = matrixRows(await matrix.text(), descriptor.id).get('Endpoint');
    expect(endpoint).toBe([...new Set(verified.map((scenario) => scenario.endpoint))].join(', '));
  });
}
