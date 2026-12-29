import { expect, test } from 'bun:test';
import { AgentTasks, effectiveConfig, taskText } from '@ovh/core';
import type {
  ExternalEnvelope,
  LiveAdapter,
  ProfileText,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { FakeLive, GptLive } from '@ovh/live';
import { VoiceIdle } from '../../packages/server/src/ingress/voice-idle';
import { sdpOffer } from '../conformance/live';
import { agentId, flush, scriptedAgent } from './agent-helper';
import { geminiFixture, google, tick } from './gemini-fixture';
import { virtualTime } from './time';
import { messagesFixture } from './messages-fixture';

const finding = 'The plan costs 12 euros per seat.';

interface Injected {
  input: ExternalEnvelope | ProfileText;
  mode: string;
  admit: (() => boolean) | undefined;
}

function profileWith(taskUpdatesSpoken?: boolean): RuntimeConfig['profile'] {
  const profile = structuredClone(effectiveConfig([], false).values.profile);
  if (taskUpdatesSpoken === undefined) return profile;
  profile.live = { ...profile.live, adapter: 'fake', adapters: { fake: { taskUpdatesSpoken } } };
  return profile;
}

function setup(options: { live?: LiveAdapter; spoken?: boolean } = {}) {
  const f = messagesFixture();
  const injected: Injected[] = [];
  let answer: boolean | 'throw' = true;
  const fake = new FakeLive();
  fake.inject = (input: ExternalEnvelope | ProfileText, mode: string, admit?: () => boolean) => {
    if (answer === 'throw') throw new Error('Provider is disconnected');
    injected.push({ input, mode, admit });
    return answer;
  };
  const live = options.live ?? fake;
  const agents = new AgentTasks({
    ...f,
    startFailure: 'The start could not be confirmed.',
    cancellation: { question: '{title} {agent}', confirm: 'Cancel', decline: 'Continue' },
    silenceNotice: '{agent} has been silent for {minutes} minutes.',
  });
  const scripts: ReturnType<typeof scriptedAgent>[] = [];
  /** A task that runs on the real ACP adapter with a scripted transport. */
  async function task(name = 'worker') {
    const script = scriptedAgent();
    const id = name === 'worker' ? agentId : parseId('agt', 'agt_' + '4'.repeat(26));
    Object.assign((script.backend as unknown as { ports: { agentId: string } }).ports, {
      agentId: id,
    });
    scripts.push(script);
    agents.register(name, id, script.backend, () =>
      script.backend.startAgent({
        agentId: id,
        cwd: '/test',
        command: 'fake',
        args: [],
        rules: [],
        skills: [],
        mcpServers: [],
      }),
    );
    await agents.start(name);
    const { taskId } = agents.submit(name, taskText(`Research ${name}`), name);
    for (let pass = 0; pass < 5; pass++) await flush();
    let calls = 0;
    const text = (value: string, extra: object = {}) =>
      script.update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: value },
        ...extra,
      });
    const tool = (extra: object = {}) =>
      script.update({
        sessionUpdate: 'tool_call',
        toolCallId: `${name}-${++calls}`,
        title: 'Read a file',
        status: 'in_progress',
        ...extra,
      });
    return {
      taskId,
      script,
      text,
      tool,
      /** Finished interim text: a tool call follows it. */
      note(value: string) {
        text(value);
        tool();
      },
    };
  }
  const claim = (callId = 'call-1') =>
    f.store.voice.claim(
      f.sessionId,
      { token: callId, callId, newStart: true },
      { hash: (value: string) => value },
    );
  const state = { ready: true, active: true, away: false, started: true };
  let opened = 0;
  const idle = (profile = profileWith(options.spoken)) =>
    new VoiceIdle({
      store: f.store,
      id: f.sessionId,
      live,
      profile,
      scheduler: f.scheduler,
      attention: f.attention,
      state: () => state,
      closeProvider() {},
      openProvider() {
        opened++;
      },
      signal() {},
    });
  claim();
  const voice = idle();
  voice.start();
  f.time.advance(250);
  const updates = () =>
    injected.flatMap(({ input, mode }) =>
      typeof input !== 'string' && input.kind === 'task_progress' && mode === 'spoken'
        ? [JSON.parse(input.text) as { taskId: string; text: string }[]]
        : [],
    );
  return {
    ...f,
    agents,
    task,
    claim,
    state,
    voice,
    idle,
    live,
    injected,
    updates,
    opened: () => opened,
    setAnswer(value: boolean | 'throw') {
      answer = value;
    },
    seconds(value: number) {
      for (let second = 0; second < value; second++) f.time.advance(1000);
    },
    /** The model says something at once. */
    say(target = voice) {
      target.output();
      f.time.advance(250);
      target.playback({ type: 'media_output', playing: false } as never);
    },
    done() {
      voice.dispose();
      agents.close();
      f.delivery.close();
      f.close();
    },
  };
}

const said = (updates: { text: string }[][]) =>
  updates.map((entries) => entries.map(({ text }) => text).join(' '));

test('the first update comes after a minute, with the finished text and an instruction', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(59);
    expect(f.updates()).toEqual([]);
    f.seconds(2);
    expect(said(f.updates())).toEqual([finding]);
    expect(f.updates()[0]![0]!.taskId).toBe(task.taskId);
    expect(f.injected.map(({ mode }) => mode)).toEqual(['silent', 'spoken']);
    expect(f.injected[0]!.input).toContain('call no tool');
    expect(f.store.events(0).filter(({ type }) => type === 'live.task_progress')).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('the next spoken update waits two minutes and holds only the new text', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(61);
    f.say();
    f.seconds(30);
    task.note('A second price is 9 euros.');
    f.seconds(85);
    expect(f.updates()).toHaveLength(1);
    f.seconds(8);
    expect(said(f.updates())).toEqual([finding, 'A second price is 9 euros.']);
    f.say();
    f.seconds(200);
    expect(f.updates()).toHaveLength(2);
  } finally {
    f.done();
  }
});

test('the replayed run speaks once, with the finding', async () => {
  const f = setup();
  try {
    const task = await f.task();
    const spoken: string[] = [];
    let seen = 0;
    /** The model stays silent after work steps and speaks after a finding. */
    const run = (seconds: number) => {
      for (let second = 0; second < seconds; second++) {
        f.seconds(1);
        for (const text of said(f.updates()).slice(seen)) {
          seen++;
          if (!text.includes('euros')) continue;
          spoken.push(text);
          f.say();
        }
      }
    };
    run(60);
    task.note('I do not need that skill here.');
    run(30);
    expect(f.updates()).toHaveLength(1);
    task.note(finding);
    run(75);
    task.text('Here is the final answer. ');
    run(20);
    task.text('The plan costs 12 euros per seat, billed yearly.');
    run(25);
    expect(spoken).toEqual([finding]);
    expect(f.updates()).toHaveLength(2);
  } finally {
    f.done();
  }
});

test('nothing is said over speech, output or running work, and only after two quiet seconds', async () => {
  const f = setup();
  try {
    const task = await f.task();
    f.voice.activity(true);
    task.note(finding);
    f.seconds(70);
    f.voice.activity(false);
    f.voice.output();
    f.seconds(5);
    f.voice.playback({ type: 'media_output', playing: false } as never);
    Object.assign(f.live, { immediateWork: true });
    f.seconds(5);
    expect(f.updates()).toEqual([]);
    Object.assign(f.live, { immediateWork: false });
    f.time.advance(1500);
    expect(f.updates()).toEqual([]);
    f.seconds(1);
    expect(said(f.updates())).toEqual([finding]);
  } finally {
    f.done();
  }
});

test('text behind the last tool call is never said, also not the sentence before it', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    task.text('x'.repeat(9000));
    f.seconds(90);
    expect(f.updates()).toEqual([]);
    // A subagent works on while the final answer is written.
    task.tool({ _meta: { claudeCode: { parentToolUseId: 'worker-1' } } });
    f.seconds(5);
    expect(f.updates()).toEqual([]);
    task.tool();
    f.seconds(3);
    expect(f.updates()).toHaveLength(1);
    expect(f.updates()[0]![0]!.text).toHaveLength(1500);
  } finally {
    f.done();
  }
});

test('only a new call of the agent itself finishes text, for Claude and Codex chunks', async () => {
  const f = setup();
  try {
    const task = await f.task();
    const settled = () => f.store.record(task.taskId)!.data;
    task.text('Claude reads.', { messageId: 'msg_01' });
    task.tool({ _meta: { claudeCode: { toolName: 'Read' } } });
    expect(settled()).toMatchObject({ outputSettled: 13 });
    task.text(' Codex answers.', { messageId: 'item_02' });
    task.script.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'worker-1',
      status: 'completed',
    });
    task.tool({ _meta: { claudeCode: { toolName: 'Read', parentToolUseId: 'worker-1' } } });
    expect(settled()).toMatchObject({ outputSettled: 13 });
    task.tool();
    expect(settled()).toMatchObject({ outputSettled: 28 });
  } finally {
    f.done();
  }
});

test('two tasks share one input and its text limit', async () => {
  const f = setup();
  try {
    const first = await f.task();
    const second = await f.task('other');
    first.note('a'.repeat(2000));
    second.note('b'.repeat(2000));
    f.seconds(61);
    expect(f.updates()).toHaveLength(1);
    expect(f.updates()[0]!.map(({ text }) => text)).toEqual(['a'.repeat(750), 'b'.repeat(750)]);
  } finally {
    f.done();
  }
});

test('a result goes first and no update follows it', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(61);
    f.say();
    f.seconds(125);
    task.note('A second price is 9 euros.');
    await task.script.finish();
    f.seconds(100);
    expect(said(f.updates())).toEqual([finding]);
    expect(JSON.stringify(f.injected.map(({ input }) => input))).toContain('task_notice');
  } finally {
    f.done();
  }
});

test('a silent model holds no result back and leaves nothing behind', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(61);
    expect(f.updates()).toHaveLength(1);
    expect(f.store.messages(f.sessionId)).toEqual([]);
    expect(f.store.pendingDelivery(f.sessionId)).toEqual([]);
    await task.script.finish();
    f.seconds(2);
    expect(JSON.stringify(f.injected.map(({ input }) => input))).toContain('task_notice');
  } finally {
    f.done();
  }
});

test('a silence notice makes the earlier text old news', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note('Old step.');
    task.script.timer.fire();
    f.seconds(5);
    // The notice itself is spoken first.
    f.say();
    f.seconds(56);
    expect(f.updates()).toEqual([]);
    task.note(finding);
    f.seconds(3);
    expect(said(f.updates())).toEqual([finding]);
  } finally {
    f.done();
  }
});

test('a task that asks is silent, the others are not', async () => {
  const f = setup();
  try {
    const asking = await f.task();
    const working = await f.task('other');
    asking.note('Before the question.');
    working.note(finding);
    asking.script.request('session/request_permission', {
      toolCall: { toolCallId: 'worker-1', title: 'Write a file' },
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    f.seconds(5);
    // The question itself is spoken first.
    f.say();
    f.seconds(65);
    expect(
      f
        .updates()
        .flat()
        .map(({ text }) => text),
    ).toEqual([finding]);
  } finally {
    f.done();
  }
});

test('a rejected input keeps the text for two minutes later', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.setAnswer(false);
    f.seconds(61);
    f.setAnswer('throw');
    f.seconds(125);
    f.setAnswer(true);
    f.injected.length = 0;
    f.seconds(121);
    expect(said(f.updates())).toEqual([finding]);
  } finally {
    f.done();
  }
});

test('the call keeps its position, a new call knows the earlier text already', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(61);
    f.voice.away();
    f.voice.start();
    f.seconds(200);
    expect(f.updates()).toHaveLength(1);
    task.text('Written before the second call.');
    f.voice.close();
    f.claim('call-2');
    f.voice.start();
    // The tool call that finishes the earlier text comes during the new call.
    task.tool();
    f.seconds(5);
    expect(f.updates()).toHaveLength(1);
    task.note('Written during the second call.');
    f.seconds(3);
    expect(said(f.updates()).at(-1)).toBe('Written during the second call.');
  } finally {
    f.done();
  }
});

test('after the hang-up nothing is said and no provider opens', async () => {
  const f = setup();
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(61);
    f.store.voice.endCall(f.sessionId);
    f.voice.close();
    task.note('Later text.');
    f.seconds(200);
    expect(f.updates()).toHaveLength(1);
    expect(f.opened()).toBe(0);
  } finally {
    f.done();
  }
});

test('the setting turns the updates off', async () => {
  for (const spoken of [false, true]) {
    const f = setup({ spoken });
    try {
      const task = await f.task();
      task.note(finding);
      f.seconds(61);
      expect(f.updates()).toHaveLength(spoken ? 1 : 0);
    } finally {
      f.done();
    }
  }
});

/** The real Gemini adapter, which holds input until Google takes it. */
async function withGemini() {
  const holder: { live?: LiveAdapter } = {};
  const proxy = new Proxy({} as LiveAdapter, {
    get(_, key) {
      const live = holder.live!;
      const value: unknown = Reflect.get(live, key);
      return typeof value === 'function' ? (value.bind(live) as unknown) : value;
    },
  });
  holder.live = new FakeLive();
  const f = setup({ live: proxy });
  // Google's side keeps its own timers, which outlive the assistant's.
  const time = virtualTime();
  const g = geminiFixture(time);
  holder.live = g.live;
  g.live.subscribe((event) => f.voice.deliveryEvent(event));
  await g.listen();
  g.receive(google.status('idle'));
  await tick();
  const sent = () =>
    g.commands().filter((frame) => JSON.stringify(frame).includes('task_progress'));
  const step = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      f.seconds(1);
      time.advance(1000);
      await tick();
    }
  };
  return { f, g, sent, step };
}

test('Gemini takes the update, stays silent and still gets the result', async () => {
  const { f, g, sent, step } = await withGemini();
  try {
    const task = await f.task();
    task.note(finding);
    await step(61);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ event_type: 'input', mode: 'queue' });
    g.receive(google.status('idle'));
    await task.script.finish();
    await step(3);
    expect(JSON.stringify(g.commands())).toContain('task_notice');
  } finally {
    g.live.close();
    f.done();
  }
});

test('an input that Gemini still holds is dropped once the moment has passed', async () => {
  for (const change of ['speech', 'tool', 'answer', 'notice', 'hang-up'] as const) {
    const { f, g, sent, step } = await withGemini();
    try {
      const task = await f.task();
      task.note(finding);
      g.receive(google.status('in_progress'));
      await step(61);
      expect(sent()).toEqual([]);
      if (change === 'speech') f.voice.activity(true);
      if (change === 'answer') task.text('Here is the final answer.');
      if (change === 'tool') Object.assign(g.live, { immediateWork: true });
      if (change === 'notice') await task.script.finish();
      if (change === 'hang-up') f.store.voice.endCall(f.sessionId);
      if (change === 'hang-up') f.state.ready = false;
      g.receive(google.status('idle'));
      await step(1);
      expect(sent()).toEqual([]);
      expect(f.store.events(0).some(({ type }) => type === 'live.task_progress')).toBe(false);
      if (change === 'speech' || change === 'tool') {
        f.voice.activity(false);
        Object.assign(g.live, { immediateWork: false });
        await step(4);
        expect(sent()).toHaveLength(1);
      }
    } finally {
      g.live.close();
      f.done();
    }
  }
});

test('GPT-Live gets the instruction as thinking and the text as commentary', async () => {
  const frames: { type: string; content?: string }[] = [];
  let receive!: (data: string) => void;
  const live = new GptLive({
    open(events) {
      receive = (data) => events.message(data);
      return {
        send(data) {
          frames.push(JSON.parse(data) as (typeof frames)[number]);
          return true;
        },
        close() {},
      };
    },
  });
  const f = setup({ live: live as unknown as LiveAdapter });
  try {
    live.connect({
      instructions: 'Speak clearly.' as ProfileText,
      history: [],
      providerGen: 1,
      model: 'gpt-live-1.1',
      voice: 'nuri',
      options: { backendModel: 'test-backend' },
    });
    receive(JSON.stringify({ type: 'session.started' }));
    const task = await f.task();
    task.note(finding);
    const before = frames.length;
    f.seconds(61);
    const sent = frames.slice(before).filter(({ type }) => type.endsWith('.append'));
    expect(sent.map(({ type }) => type)).toEqual([
      'session.thinking.append',
      'session.commentary.append',
    ]);
    expect(sent[1]!.content).toContain(finding);
  } finally {
    live.close();
    f.done();
  }
});

test('an update that a Gemini renewal loses comes again, once', async () => {
  const { f, g, sent, step } = await withGemini();
  try {
    const task = await f.task();
    task.note(finding);
    g.receive(google.status('in_progress'));
    await step(61);
    g.receive(google.reconnect);
    await g.live.negotiate(sdpOffer);
    g.receive(google.connected);
    g.live.readyToneEnded();
    g.receive(google.status('idle'));
    await step(100);
    expect(sent()).toHaveLength(1);
  } finally {
    g.live.close();
    f.done();
  }
});

test('the voice switch stops the updates and starts them again, and a result still comes', async () => {
  const f = setup();
  try {
    const task = await f.task();
    f.voice.taskUpdates(false);
    task.note(finding);
    f.seconds(200);
    expect(f.updates()).toEqual([]);
    f.voice.taskUpdates(true);
    f.seconds(2);
    expect(said(f.updates())).toEqual([finding]);
    f.say();
    f.voice.taskUpdates(false);
    task.note('A second price is 9 euros.');
    await task.script.finish();
    f.seconds(200);
    expect(f.updates()).toHaveLength(1);
    expect(JSON.stringify(f.injected.map(({ input }) => input))).toContain('task_notice');
  } finally {
    f.done();
  }
});

test('the voice switch holds for every task of the call and ends with it', async () => {
  const f = setup();
  try {
    const first = await f.task();
    f.voice.taskUpdates(false);
    // A lost connection and a resumed call keep it, as for a task that starts later.
    f.voice.away();
    f.voice.start();
    const second = await f.task('other');
    first.note(finding);
    second.note(finding);
    f.seconds(200);
    expect(f.updates()).toEqual([]);
    f.voice.close();
    f.claim('call-2');
    f.voice.start();
    first.note('Written during the second call.');
    f.seconds(3);
    expect(said(f.updates())).toEqual(['Written during the second call.']);
  } finally {
    f.done();
  }
});

test('the voice switch turns updates on for a call whose setting has them off', async () => {
  const f = setup({ spoken: false });
  try {
    const task = await f.task();
    task.note(finding);
    f.seconds(100);
    expect(f.updates()).toEqual([]);
    f.voice.taskUpdates(true);
    f.seconds(2);
    expect(said(f.updates())).toEqual([finding]);
    f.voice.close();
    f.claim('call-2');
    f.voice.start();
    task.note('Written during the second call.');
    f.seconds(100);
    expect(f.updates()).toHaveLength(1);
  } finally {
    f.done();
  }
});

test('a Gemini renewal in the call keeps the voice switch', async () => {
  const { f, g, sent, step } = await withGemini();
  try {
    const task = await f.task();
    f.voice.taskUpdates(false);
    g.receive(google.reconnect);
    await g.live.negotiate(sdpOffer);
    g.receive(google.connected);
    g.live.readyToneEnded();
    g.receive(google.status('idle'));
    task.note(finding);
    await step(100);
    expect(sent()).toEqual([]);
    f.voice.taskUpdates(true);
    await step(3);
    expect(sent()).toHaveLength(1);
  } finally {
    g.live.close();
    f.done();
  }
});

test('an update that Gemini holds is dropped when the caller turns the updates off', async () => {
  const { f, g, sent, step } = await withGemini();
  try {
    const task = await f.task();
    task.note(finding);
    g.receive(google.status('in_progress'));
    await step(61);
    f.voice.taskUpdates(false);
    g.receive(google.status('idle'));
    await step(100);
    expect(sent()).toEqual([]);
  } finally {
    g.live.close();
    f.done();
  }
});
