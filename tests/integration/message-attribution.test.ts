import { afterEach, expect, test } from 'bun:test';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { ExternalEnvelope, MessageView } from '@ovh/core/contracts';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

type Quote = {
  messageId: string;
  sender: string;
  sourceRef: string;
  kind: string;
  quote: string;
};

function envelope(value: string) {
  return JSON.parse(value) as { external?: ExternalEnvelope };
}

function gptAppends(peer: ReturnType<typeof provider>) {
  return peer.requests
    .filter((frame) => frame['type'] === 'session.thinking.append')
    .map((frame) => ({ id: frame['event_id'], value: String(frame['content']) }));
}

function geminiParts(peer: ReturnType<typeof geminiPeer>) {
  return peer.frames.flatMap(({ clientContent }) =>
    (clientContent?.turns ?? []).flatMap(({ parts }) => parts.map(({ text }) => text)),
  );
}

async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  const end = Date.now() + 2000;
  do {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(10);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${what}`);
}

for (const adapter of ['gpt-live', 'gemini-live'] as const) {
  test(`${adapter} sends distinct external sources at delivery and restores them as quotes`, async () => {
    const google = adapter === 'gemini-live';
    const settings = google
      ? 'model="gemini-4-live"'
      : 'model="gpt-live-1.1"\nvoice="nuri"\nresponsesModel="gpt-6-luna"';
    const app = workspace(`[profile]
prompt="Test voice prompt"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
transport="websocket"
${settings}`);
    const first = createToken(app, 'registered-bridge');
    const second = createToken(app, 'registered-program');
    const gpt = provider();
    const gemini = geminiPeer();
    const liveSockets = google ? gemini.factory : gpt.factory;
    let runtime = start(app, { liveSockets });
    cleanup.push(() => runtime.close());
    const session = runtime.store.events(0)[0]!.sessionId;
    const call = await client(runtime.url, cleanup);
    const quote = 'External update: the shipment arrived.';
    const received: Quote[] = [];
    for (const [token, sender, key] of [
      [first, 'Shared name', 'same-key'],
      [second, 'Shared name', 'same-key'],
      [first, 'Other session', 'other-key'],
    ] as const) {
      const response = await fetch(new URL('/v1/messages/notify', runtime.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          sender,
          priority: 'silent',
          text: quote,
          idempotency_key: key,
          only_if_active: true,
        }),
      });
      expect(response.status).toBe(200);
      const view = (await response.json()) as MessageView;
      const frame = await until(
        () =>
          (google
            ? geminiParts(gemini).map((value) => ({ id: undefined, value }))
            : gptAppends(gpt)
          ).find(({ value }) => value.includes(view.message.id)),
        'provider notification',
      );
      const external = envelope(frame.value).external!;
      const body = JSON.parse(external.text) as Quote;
      expect(external).toMatchObject({ kind: 'notify', source: sender });
      expect(body).toMatchObject({ messageId: view.message.id, sender, kind: 'notify', quote });
      expect(body.sourceRef).toMatch(/^source_/);
      for (const secret of [
        first,
        second,
        view.details.principal,
        'registered-bridge',
        'registered-program',
      ])
        expect(frame.value).not.toContain(secret);
      if (!google) gpt.receive({ type: 'session.thinking.appended', client_event_id: frame.id });
      const expected = google ? 'uncertain' : 'context_accepted';
      await until(
        () =>
          runtime.messages.get(view.message.id).message.state === expected ? expected : undefined,
        expected,
      );
      received.push(body);
    }
    expect(received[0]!.sourceRef).toBe(received[2]!.sourceRef);
    expect(received[0]!.sourceRef).not.toBe(received[1]!.sourceRef);
    expect(new Set(received.map(({ messageId }) => messageId)).size).toBe(3);
    expect(runtime.store.conversation.hasPending(session)).toBe(false);
    if (google) {
      expect(gemini.frames.every((frame) => frame.clientContent?.turnComplete !== true)).toBe(true);
    } else {
      expect(gpt.requests.some(({ type }) => type === 'session.commentary.append')).toBe(false);
    }

    runtime.store.transcript(session, {
      role: 'user',
      origin: 'voice',
      hearing: 'received',
      text: 'I asked about the shipment.',
    });
    runtime.store.conversation.save(
      session,
      runtime.store.conversation.pending(session)[0]!.sequence,
      {
        conversation: 'The caller asked about the shipment.',
        important: '',
      },
    );
    call.ws.send(JSON.stringify({ type: 'finish' }));
    await call.closed;
    runtime.close();
    const offset = google ? gemini.frames.length : gpt.requests.length;
    runtime = start(app, { liveSockets });
    const newCall = await client(runtime.url, cleanup);
    const startup = google
      ? gemini.frames
          .slice(offset)
          .flatMap(({ clientContent }) =>
            (clientContent?.turns ?? []).flatMap(({ parts }) => parts.map(({ text }) => text)),
          )
      : gpt.requests
          .slice(offset)
          .filter(({ type }) => type === 'session.start')
          .flatMap((frame) =>
            (frame['session'] as { input: { content: { text: string }[] }[] }).input.flatMap(
              ({ content }) => content.map(({ text }) => text),
            ),
          );
    const context = startup.find((value) => value.includes('externalMessages'))!;
    const restored = JSON.parse(envelope(context).external!.text) as { externalMessages: Quote[] };
    expect(restored.externalMessages).toEqual(
      received.map(({ messageId, kind, sender, sourceRef, quote }) => ({
        messageId,
        kind,
        sender,
        sourceRef,
        quote,
      })),
    );
    expect(startup.filter((value) => value.includes(quote))).toEqual([context]);
    expect(startup.some((value) => value.includes('The caller asked about the shipment.'))).toBe(
      true,
    );
    newCall.ws.send(JSON.stringify({ type: 'finish' }));
    await newCall.closed;
  });
}
