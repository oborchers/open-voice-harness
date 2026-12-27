import { expect, test } from 'bun:test';
import { artifactTopic, conversationId, ProjectInbox, withTaskTopic } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ArtifactInput, JsonValue, TranscriptEntry } from '@ovh/core/contracts';
import { artifactTool } from '../../packages/agents/src/artifact';
import { recordedActivity } from '../../apps/web/state/recorded-activity';
import { taskBoard } from '../../apps/web/state/tasks';
import { threadItems } from '../../apps/web/state/thread';
import { storedTaskResult } from '../../packages/core/src/agent-task/metadata';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import { artifactContext } from '../../packages/server/src/ingress/voice-context';
import { messagesFixture } from './messages-fixture';

const topic = 'Kitchen renovation';

function setup(subject: { topic?: string } = { topic }) {
  const f = messagesFixture();
  const { store, sessionId } = f;
  const task = parseId('task', 'task_01K00000000000000000000001');
  store.putRecord({
    id: task,
    sessionId,
    conversationId: conversationId(sessionId),
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Order tiles',
      output: 'Ordered.',
      finishedAt: '2026-12-10T12:00:00.000Z',
      ...subject,
    },
  });
  const writer = store.acpOutput.writer(task, { after: () => () => undefined });
  writer.write({
    phase: 'turn',
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'resource',
        resource: { uri: 'file:///out/plan.pdf', mimeType: 'application/pdf', blob: 'JVBERg==' },
      },
    },
  });
  writer.flush();
  const [returned] = store.acpOutput.files(sessionId, conversationId(sessionId), task);
  const file = parseId('upl', returned!.reference.split('/').at(-1)!);
  const artifact = store.artifacts.create(sessionId, {
    id: parseId('art', 'art_01K00000000000000000000001'),
    title: 'plan.pdf',
    text: 'The plan.',
    file: { id: file, name: 'plan.pdf', mediaType: 'application/pdf', size: 4 },
    changedBy: { kind: 'client', name: 'worker' },
  });
  // Storing a settled task writes its result into the transcript.
  return { ...f, task, artifact, file };
}

test('a result and a file of a task read with the topic of the task, which only the task holds', () => {
  const f = setup();
  try {
    const [entry] = f.store.conversations.history(f.sessionId);
    expect(entry).not.toHaveProperty('topic');
    expect(withTaskTopic(f.store, entry!)).toMatchObject({ topic });
    const events = f.store.events(0).filter(({ type }) => type === 'conversation.transcript');
    expect(events.at(-1)!.data).toMatchObject({ topic });
    expect(f.artifact.data).not.toHaveProperty('topic');
    expect(artifactTopic(f.store, f.artifact)).toBe(topic);
    expect(artifactContext(f.store, f.sessionId).content).toMatchObject({ artifact: { topic } });
  } finally {
    f.close();
  }
});

test('the model gets the topic as material wherever it reads the task, its result or a text', () => {
  const f = setup();
  try {
    expect(storedTaskResult(f.store.record(f.task) as never)).toMatchObject({ topic });
    const read = (id: string) =>
      artifactTool(artifactPorts(f.store, f.sessionId), {
        action: 'open',
        id,
      } as ArtifactInput) as Record<string, JsonValue>;
    expect(read(f.artifact.id)).toMatchObject({ topic });
    const results = f.store.outcomes.page(f.sessionId, {
      boundary: null,
      history: true,
      limit: 5,
      offset: 0,
    });
    expect(results).toMatchObject([{ taskId: f.task, topic }]);
    const other = f.store.create('/test').id;
    const inbox = new ProjectInbox({ ports: { ...f, sessionId: other } } as never);
    expect(inbox.read({ view: 'history', offset: 0, id: null } as never)).toMatchObject({
      results: { items: [{ topic }] },
    });
  } finally {
    f.close();
  }
});

test('without a topic no read carries one', () => {
  const f = setup({});
  try {
    const [entry] = f.store.conversations.history(f.sessionId);
    expect(withTaskTopic(f.store, entry!)).toBe(entry!);
    const reads = [
      storedTaskResult(f.store.record(f.task) as never),
      artifactContext(f.store, f.sessionId).content,
      f.store.outcomes.page(f.sessionId, { boundary: null, history: true, limit: 5, offset: 0 }),
      f.store.events(0).map(({ data }) => data),
    ];
    expect(artifactTopic(f.store, f.artifact)).toBeUndefined();
    expect(JSON.stringify(reads)).not.toContain('"topic"');
  } finally {
    f.close();
  }
});

test('other rows of the transcript and a lost task get no topic', () => {
  const f = setup();
  try {
    const [entry] = f.store.conversations.history(f.sessionId);
    const { toolEvent, ...plain } = entry!;
    expect(withTaskTopic(f.store, plain)).toBe(plain);
    const call: TranscriptEntry = { ...plain, toolEvent: { ...toolEvent!, kind: 'tool_call' } };
    expect(withTaskTopic(f.store, call)).toBe(call);
    expect(withTaskTopic({ record: () => undefined }, entry!)).toBe(entry!);
  } finally {
    f.close();
  }
});

test('the transcript row, the recorded row and the task card of the browser carry it', () => {
  const f = setup();
  try {
    const entries = f.store.conversations
      .history(f.sessionId)
      .map((entry) => withTaskTopic(f.store, entry));
    const items = threadItems(entries, {}, conversationId(f.sessionId));
    expect(items).toMatchObject([{ topic }]);
    expect(recordedActivity(items)).toMatchObject([{ id: f.task, topic }]);
    const record = f.store.record(f.task)!;
    expect(taskBoard({ [f.task]: record as never }, {}).tasks).toMatchObject([{ topic }]);
  } finally {
    f.close();
  }
});
