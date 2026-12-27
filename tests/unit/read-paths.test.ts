import { expect, test } from 'bun:test';
import {
  AgentTasks,
  conversationId,
  conversationUpdates,
  Messages,
  OperatorInbox,
  PendingInputs,
  ProjectInbox,
  Tokens,
  type ReadPath,
} from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ExternalEnvelope, Fetched, LiveAdapter } from '@ovh/core/contracts';
import { artifactTool } from '../../packages/agents/src/artifact';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import { RemoteMcpTasks } from '../../packages/server/src/bootstrap/remote-mcp-tasks';
import { TypedContext } from '../../packages/server/src/ingress/typed-context';
import { VoiceArtifactChanges } from '../../packages/server/src/ingress/voice-artifact';
import { connectionContext } from '../../packages/server/src/ingress/voice-context';
import { digest } from './helpers';
import { messagesFixture } from './messages-fixture';

type Kind = 'notice' | 'question' | 'result' | 'text';
interface Subject {
  id: string;
  /** Hands the entry to the model along this way, to the point where the model has it. */
  accept(fetched?: Fetched): unknown;
  /** The same handoff without that point. Absent where the way has none of its own. */
  refuse?(fetched?: Fetched): unknown;
  /** Writes a newer version. A message has only one. */
  newer?(): void;
}
type Cell = ((w: World) => Subject) | string;
type World = ReturnType<typeof world>;
const writer = { kind: 'client', name: 'content-agent' } as const;

/** One conversation, or a second one beside it for the way that only reads other ones. */
function world() {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
  const tokens = new Tokens(f.db, digest, f.ids);
  const other = () => {
    const sessionId = f.store.create('/test').id;
    const inputs = new PendingInputs({ ...f, sessionId, ...f.time });
    // A sender without a task of its own, as the routing of the server names it.
    const messages: Messages = new Messages({
      ...f,
      sessionId,
      inputs,
      route: (_, __, ___, operation) => operation(messages, undefined, true),
    });
    const principal = `token:${tokens.register('fixture-other'.repeat(4), 'other')}`;
    return { sessionId, messages, principal };
  };
  const item = (id: string) => inbox.detail(id, 0)!.item;
  const choose = (id: string, readState: 'read' | 'unread') =>
    inbox.setRead(id, { readState, readRevision: item(id).readRevision! });
  return { ...f, inbox, other, item, choose, state: (id: string) => item(id).readState };
}

function notice(w: World) {
  return w.messages.notify({ sender: 'worker', priority: 'silent', text: 'An update.' }).message.id;
}

function question(w: World) {
  return w.messages.ask({ sender: 'worker', question: 'Continue?', idempotency_key: 'ask' }).message
    .id;
}

function sharedNotice(w: World) {
  const { messages, principal } = w.other();
  const input = { sender: 'worker', priority: 'silent', text: 'At home.' } as const;
  return messages.notify({ ...input, topic: 'location' }, principal).message.id;
}

function otherQuestion(w: World) {
  const { messages, principal } = w.other();
  const input = { sender: 'worker', question: 'Continue?', idempotency_key: 'other' };
  return messages.ask(input, principal).message.id;
}

/** The finished result of an agent task, with the revision that a newer outcome replaces. */
function taskResult(w: World, sessionId = w.sessionId) {
  const id = parseId('task', w.ids.next('task'));
  w.store.putRecord({
    id,
    sessionId,
    conversationId: conversationId(sessionId),
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Write report',
      noticePending: true,
      output: 'Done',
      finishedAt: w.clock.now(),
    },
  });
  const newer = () => {
    w.store.transcript(sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      taskId: id,
      text: 'Updated',
      toolEvent: { kind: 'agent_result', tool: 'agent_submit', state: 'completed' },
    });
  };
  return { id, newer };
}

/** The finished reply of a remote tool call, which also has a message of its own. */
function remoteReply(w: World) {
  const id = parseId('call', w.ids.next('call'));
  const time = w.clock.now();
  w.store.putRecord({
    id,
    sessionId: w.sessionId,
    state: 'succeeded',
    data: {
      scope: 'live:1',
      providerCallId: 'original',
      providerGen: 1,
      name: 'ask_session',
      input: {},
      remoteTask: {
        server: 'fixture',
        endpoint: 'fixture',
        account: 'fixture',
        tool: 'ask_session',
        state: 'completed',
        taskId: 'remote-task',
        createdAt: time,
        result: { content: [{ type: 'text', text: 'Answered.' }] },
      },
    },
  });
  const reply = {
    role: 'agent',
    origin: 'agent',
    hearing: 'uncertain',
    text: 'Answered.',
    toolEvent: {
      kind: 'task_reply',
      state: 'completed',
      source: 'fixture',
      tool: 'ask_session',
      callId: id,
    },
  } as const;
  w.store.transcript(w.sessionId, reply);
  const newer = () => {
    w.store.transcript(w.sessionId, { ...reply, text: 'Answered again.' });
  };
  return { id, newer };
}

function sharedText(w: World) {
  const artifact = w.store.artifacts.create(w.sessionId, {
    id: parseId('art', w.ids.next('art')),
    title: 'Draft',
    text: 'Wording',
    changedBy: writer,
  });
  const newer = () => {
    w.store.artifacts.change(artifact, { revision: 1, text: 'New wording' }, writer);
  };
  return { id: artifact.id, newer };
}

/** An announcement in the call: handed off, then accepted or interrupted. */
function announced(w: World, id: string, priority: 'pause' | 'silent'): Subject {
  const settle = (outcome: 'accepted' | 'interrupted') => {
    const item = w.delivery.take(priority)!;
    w.delivery.settle(item.attemptId, { outcome });
  };
  return { id, accept: () => settle('accepted'), refuse: () => settle('interrupted') };
}

function typedTurn(w: World, id: string): Subject {
  const run = async (aborted: boolean) => {
    const message = {
      id: parseId('txt', w.ids.next('txt')),
      conversationId: conversationId(w.sessionId),
      input: { text: 'What is new?', attachments: [] as [] },
      state: 'running' as const,
    };
    w.store.typed.put(w.sessionId, message);
    w.store.transcript(w.sessionId, {
      role: 'user',
      text: message.input.text,
      origin: 'typed',
      hearing: 'received',
      typedMessageId: message.id,
    });
    const context = new TypedContext({
      store: w.store,
      session: w.sessionId,
      files: {} as never,
      now: w.clock.now,
    });
    const stop = new AbortController();
    if (aborted) stop.abort();
    const turn = context.turn(
      { turn: () => Promise.resolve({ text: '', toolCalls: [], finish: 'stop' }) },
      message,
      'UTC',
    );
    await turn({} as never, stop.signal, () => {});
  };
  return { id, accept: () => run(false), refuse: () => run(true) };
}

function textChange(w: World): Subject {
  const contexts: ExternalEnvelope[] = [];
  const live = {
    inject: (context: ExternalEnvelope) => (contexts.push(context), true),
  } as unknown as LiveAdapter;
  const changes = new VoiceArtifactChanges({ store: w.store, sessionId: w.sessionId, live });
  changes.start();
  const { id, newer } = sharedText(w);
  const acknowledge = async () => {
    await Promise.resolve();
    changes.event({ type: 'injectAck', providerGen: 0, id: contexts[0]!.id, mode: 'silent' });
  };
  return { id, newer, accept: acknowledge, refuse: () => Promise.resolve() };
}

function callBrief(w: World): Subject {
  const { id, newer } = sharedText(w);
  const changes = new VoiceArtifactChanges({
    store: w.store,
    sessionId: w.sessionId,
    live: {} as LiveAdapter,
  });
  const brief = () =>
    w.store.voice.holdBrief(w.sessionId, 0, connectionContext(w.store, w.sessionId).refs);
  const accept = () => {
    brief();
    changes.event({ type: 'ready', providerGen: 0 });
  };
  return { id, newer, accept, refuse: brief };
}

function updates(w: World, view: 'notices' | 'questions', id: string): Subject {
  const read = conversationUpdates(w.messages, w.inputs);
  return {
    id,
    accept: (fetched) => read({ view, id }, fetched),
    refuse: (fetched) => read({ view: 'overview' }, fetched),
  };
}

function projectInbox(w: World, id: string, view: 'recap' | 'shared_notices'): Subject {
  const read = new ProjectInbox(w.messages);
  return {
    id,
    accept: (fetched) => read.read({ view, id: null, offset: null, topic: null }, { fetched }),
  };
}

const never = {
  announced: 'A text is never announced.',
  fetched: 'Only the result of a task or a call is fetched this way.',
  titles: 'This way names texts by title at most, and a title does not count.',
  brief: 'A state brief names this by ID and state, without its content.',
};

const paths: Record<ReadPath, Record<Kind, Cell>> = {
  announcement: {
    notice: (w) => announced(w, notice(w), 'silent'),
    question: (w) => announced(w, question(w), 'pause'),
    result: (w) => {
      const { id, newer } = taskResult(w);
      return { ...announced(w, id, 'pause'), newer };
    },
    text: never.announced,
  },
  agent_result: {
    notice: never.fetched,
    question: never.fetched,
    result: (w) => {
      const tasks = new AgentTasks({ ...w, startFailure: '' });
      const { id, newer } = taskResult(w);
      return {
        id,
        newer,
        accept: (fetched) => tasks.status(id, true, fetched),
        refuse: (fetched) => tasks.status(id, false, fetched),
      };
    },
    text: never.fetched,
  },
  mcp_result: {
    notice: never.fetched,
    question: never.fetched,
    result: (w) => {
      const tasks = new RemoteMcpTasks({ ...w, client: () => undefined });
      const { id, newer } = remoteReply(w);
      const accept = (fetched?: Fetched) => tasks.detail(id, 0, fetched);
      return { id, newer, accept, refuse: () => tasks.list(0) };
    },
    text: never.fetched,
  },
  conversation_updates: {
    notice: (w) => updates(w, 'notices', notice(w)),
    question: (w) => updates(w, 'questions', question(w)),
    result: (w) => {
      const read = conversationUpdates(w.messages, w.inputs);
      // The view lists what arrived since the last call ended.
      w.store.voice.endCall(w.sessionId);
      const { id, newer } = taskResult(w);
      return {
        id,
        newer,
        accept: (fetched) => read({ view: 'results' }, fetched),
        refuse: (fetched) => read({ view: 'overview' }, fetched),
      };
    },
    text: never.titles,
  },
  inbox_tool: {
    notice: (w) => projectInbox(w, sharedNotice(w), 'shared_notices'),
    question: (w) => projectInbox(w, otherQuestion(w), 'recap'),
    result: (w) => {
      const { id, newer } = taskResult(w, w.other().sessionId);
      return { ...projectInbox(w, id, 'recap'), newer };
    },
    text: never.titles,
  },
  artifact_tool: {
    notice: never.titles,
    question: never.titles,
    result: never.titles,
    text: (w) => {
      const ports = artifactPorts(w.store, w.sessionId);
      const { id, newer } = sharedText(w);
      return {
        id,
        newer,
        accept: () => artifactTool(ports, { action: 'open', id }),
        refuse: () => artifactTool(ports, { action: 'close', id, revision: 1 }),
      };
    },
  },
  typed_turn: {
    notice: (w) => typedTurn(w, notice(w)),
    question: (w) => typedTurn(w, question(w)),
    result: (w) => {
      const { id, newer } = remoteReply(w);
      return { ...typedTurn(w, id), newer };
    },
    text: (w) => {
      const { id, newer } = sharedText(w);
      return { ...typedTurn(w, id), newer };
    },
  },
  text_change: {
    notice: never.brief,
    question: never.brief,
    result: never.brief,
    text: textChange,
  },
  call_brief: {
    notice: never.brief,
    question: never.brief,
    result: never.brief,
    text: callBrief,
  },
};

const cells = Object.entries(paths).flatMap(([path, row]) =>
  Object.entries(row).flatMap(([kind, cell]) =>
    typeof cell === 'string' ? [] : [[path, kind, cell] as const],
  ),
);

test.each(cells)('%s reads a %s once the model has it', async (_, kind, cell) => {
  const w = world();
  const subject = cell(w);
  if (subject.refuse) {
    await subject.refuse();
    expect(w.state(subject.id)).toBe('unread');
  }
  const fresh = world();
  const read = cell(fresh);
  await read.accept();
  expect(fresh.state(read.id)).toBe('read');
  // Reading answers nothing: the question stays open.
  if (kind === 'question') {
    const detail = fresh.inbox.detail(read.id, 0);
    expect(detail?.item.kind).toBe('question');
  }
});

test.each(cells)('%s keeps a %s that the user marked unread', async (_, __, cell) => {
  const w = world();
  const subject = cell(w);
  // Chosen on an entry that has no mark yet.
  w.choose(subject.id, 'unread');
  await subject.accept();
  expect(w.state(subject.id)).toBe('unread');
});

test.each(cells.filter(([, kind]) => kind === 'result' || kind === 'text'))(
  '%s leaves a newer version of a %s unread',
  async (_, __, cell) => {
    const w = world();
    const subject = cell(w);
    await subject.accept();
    subject.newer!();
    expect(w.state(subject.id)).toBe('unread');
  },
);

const fetchPaths = ['agent_result', 'mcp_result', 'conversation_updates', 'inbox_tool'];

test.each(cells.filter(([path]) => fetchPaths.includes(path)))(
  '%s names the %s that it returns, and only then',
  async (path, _, cell) => {
    const named: string[] = [];
    const collect: Fetched = (by, items) => named.push(...items.map((item) => `${by} ${item.id}`));
    const subject = cell(world());
    await subject.refuse?.(collect);
    expect(named.filter((entry) => entry.endsWith(subject.id))).toEqual([]);
    const fresh = cell(world());
    await fresh.accept(collect);
    expect(named).toContain(`${path} ${fresh.id}`);
  },
);
