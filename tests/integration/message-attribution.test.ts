import { grantFixtureMessages, previousMessageRouting } from '../fixtures/message-access';
import { afterEach, expect, test } from 'bun:test';
import { FakeAgent } from '@ovh/agents';
import { conversationId } from '@ovh/core';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { ExternalEnvelope, MessageView, ModelTurn, TaskId } from '@ovh/core/contracts';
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
  taskId?: TaskId;
  kind: string;
  quote: string;
  createdAt: string;
  validity: string;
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
${settings}
[profile.agents.worker]
backend="attribution-test"
sender="registered-bridge"`);
    const first = createToken(app, 'registered-bridge');
    const second = createToken(app, 'registered-program');
    const gpt = provider();
    const gemini = geminiPeer();
    const liveSockets = google ? gemini.factory : gpt.factory;
    const turns: ModelTurn[] = [];
    const ports = {
      textModel: {
        turn(input: ModelTurn) {
          turns.push(input);
          return Promise.resolve({
            text: 'Shipment noted.',
            toolCalls: [],
            finish: 'stop' as const,
          });
        },
      },
      liveSockets,
      agents: {
        backends: new Map<
          string,
          import('../../packages/server/src/bootstrap/agent-backends').AgentBackendFactory
        >([
          [
            'attribution-test',
            ({ id }) => ({
              backend: new FakeAgent(id),
              connect: () => Promise.resolve(),
            }),
          ],
        ]),
      },
    };
    previousMessageRouting(app);
    let runtime = start(app, ports);
    const submission = await runtime.tools.invoke('agent_submit', {
      agent: 'worker',
      prompt: 'Check the shipment',
      idempotency_key: 'shipment-task',
    });
    const {
      result: { taskId },
    } = JSON.parse(submission.text) as { result: { taskId: TaskId } };
    expect(taskId).toBeDefined();
    cleanup.push(() => runtime.close());
    const session = runtime.store.events(0)[0]!.sessionId;
    grantFixtureMessages(app, second, session);
    const call = await client(runtime.url, cleanup);
    const quote = 'External update: the shipment arrived.';
    const guardedQuote = 'Only for the current call.';
    const received: Quote[] = [];
    for (const [token, sender, key, text, conditional] of [
      [first, 'Shared name', 'same-key', quote, false],
      [second, 'Shared name', 'same-key', quote, false],
      [first, 'Other session', 'other-key', quote, false],
      [first, 'Other session', 'this-call', guardedQuote, true],
    ] as const) {
      const response = await fetch(new URL('/v1/messages/notify', runtime.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          sender,
          priority: 'silent',
          text,
          idempotency_key: key,
          only_if_active: conditional,
          ...(token === first ? { task_id: taskId } : {}),
        }),
      });
      expect(response.status).toBe(200);
      const view = (await response.json()) as MessageView;
      expect(view.details.standalone).toBe(token === second ? true : undefined);
      if (token === second) await runtime.tools.invoke('message_resume', {});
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
      expect(body).toMatchObject({
        messageId: view.message.id,
        sender,
        kind: 'notify',
        quote: text,
        createdAt: view.details.createdAt,
        validity: 'current',
      });
      expect(body.sourceRef).toMatch(/^source_/);
      expect(body.taskId).toBe(token === first ? taskId : undefined);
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
    const guarded = received.find(({ quote }) => quote === guardedQuote)!;
    expect(new Set(received.map(({ messageId }) => messageId)).size).toBe(4);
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
    if (google) {
      expect(runtime.messages.get(guarded.messageId)).toMatchObject({
        message: { state: 'uncertain' },
        details: { callEnded: true },
        attempts: [{ data: { transportAccepted: true } }],
      });
    } else {
      expect(runtime.messages.get(guarded.messageId).message.state).toBe('context_accepted');
    }
    const waiting = runtime.messages.ask({
      question: 'Pending before the next call?',
      sender: 'Offline',
      idempotency_key: 'waiting',
    });
    const displaced = runtime.messages.notify({
      text: 'Replaced before the next call.',
      priority: 'silent',
      sender: 'Offline',
      key: 'slot',
      idempotency_key: 'old',
    });
    const withdrawn = runtime.messages.notify({
      text: 'Withdrawn before the next call.',
      priority: 'silent',
      sender: 'Offline',
      key: 'slot',
      idempotency_key: 'new',
    });
    expect(runtime.messages.get(displaced.message.id).message.state).toBe('superseded');
    expect(runtime.messages.cancel(withdrawn.message.id, 'local').message.state).toBe('withdrawn');
    runtime.close();
    const offset = google ? gemini.frames.length : gpt.requests.length;
    runtime = start(app, ports);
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
    const stored = runtime.store.conversations
      .history(session)
      .find(({ messageId }) => messageId === guarded.messageId);
    expect(stored).toMatchObject({ text: guardedQuote, taskId });
    expect(runtime.messages.get(waiting.message.id).details.answer).toBeUndefined();
    const context = startup.find((value) => value.includes('externalMessages'))!;
    const restored = JSON.parse(envelope(context).external!.text) as { externalMessages: Quote[] };
    expect(restored.externalMessages).toEqual(
      received
        .filter((item) => !google || item !== guarded)
        .map(({ messageId, kind, sender, sourceRef, quote, taskId, createdAt, validity }) => ({
          messageId,
          kind,
          sender,
          sourceRef,
          quote,
          createdAt,
          validity,
          ...(taskId ? { taskId } : {}),
        })),
    );
    if (google) {
      expect(
        startup.some((value) => value.includes(guardedQuote) || value.includes(guarded.messageId)),
      ).toBe(false);
    }
    for (const view of [waiting, displaced, withdrawn])
      expect(context).not.toContain(view.details.text);
    expect(startup.some((value) => value.includes('The caller asked about the shipment.'))).toBe(
      true,
    );
    newCall.ws.send(JSON.stringify({ type: 'finish' }));
    await newCall.closed;
    const typed = await fetch(
      new URL(`/v1/conversations/${conversationId(session)}/messages`, runtime.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-shipment' },
        body: JSON.stringify({ text: 'Which shipment update came from the task?' }),
      },
    );
    expect(typed.status).toBe(200);
    const turn = await until(() => turns[0], 'typed model turn');
    const history = JSON.parse(turn.summary!.text) as { history: { external?: Quote }[] };
    const [bound, unbound] = received;
    expect(
      history.history.find(({ external }) => external?.messageId === bound!.messageId)?.external,
    ).toMatchObject({ taskId, sourceRef: bound!.sourceRef, sender: bound!.sender, quote });
    expect(
      history.history.find(({ external }) => external?.messageId === unbound!.messageId)?.external,
    ).toMatchObject({ sourceRef: unbound!.sourceRef, sender: unbound!.sender, quote });
    expect(
      history.history.find(({ external }) => external?.messageId === unbound!.messageId)?.external,
    ).not.toHaveProperty('taskId');
  });
}
