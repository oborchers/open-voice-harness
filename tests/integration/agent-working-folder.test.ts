import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createToken } from '@ovh/server';
import type {
  AgentAcceptance,
  ExternalEnvelope,
  JsonValue,
  ModelStep,
  TaskId,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { waitAgentTask } from './agent-wait';
import { client, geminiPeer, provider } from './live-tool-helper';
import { rpc } from './mcp-helper';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-task-folder-')));
  cleanup.push(() => rmSync(root, { force: true, recursive: true }));
  const home = join(root, 'home');
  const cwd = join(root, 'conversation');
  const standard = join(root, 'default');
  const first = join(root, 'first-project', 'website');
  const second = join(root, 'second-project', 'website');
  const untrusted = join(root, 'untrusted');
  for (const dir of [home, cwd, standard, first, second, untrusted]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'AGENTS.md'), 'Native rules in ' + dir);
    writeFileSync(join(dir, 'translated.md'), 'Translated rules in ' + dir);
  }
  for (const dir of [first, second, untrusted]) {
    mkdirSync(join(dir, '.ovh'));
    writeFileSync(join(dir, '.ovh', 'config.toml'), 'Invalid TOML if project config is loaded');
    writeFileSync(join(dir, '.ovh', 'hooks.toml'), 'Invalid TOML if project hooks are loaded');
  }
  const log = join(root, 'processes');
  const args = [resolve('tests/fixtures/agent-working-folder-peer.mjs'), log];
  const options = { cwd, home, port: 0 };
  const path = join(home, 'config.toml');
  const configure = (extra = '', defaultFolder = standard, auth = 'none') =>
    writeFileSync(
      path,
      `config_version=1
trusted_folders=${JSON.stringify([first, second])}
[auth]
mode="${auth}"
[profile]
prompt="Test assistant"
agent_process_limit=1
[profile.agent_jobs]
agents=["worker"]
[profile.agents.worker]
backend="acp"
harness="codex"
cwd=${JSON.stringify(defaultFolder)}
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify(args)}
translate_sources=true
rules=["translated.md"]
${extra}`,
    );
  const start = (ports?: Parameters<typeof startTestRuntime>[1]) => {
    const runtime = startTestRuntime(options, ports);
    cleanup.push(() => runtime.close());
    return runtime;
  };
  const processes = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { processFolder: string })
      : [];
  return { root, cwd, options, start, configure, first, second, untrusted, standard, processes };
}

interface ToolResult {
  status: string;
  result: JsonValue;
}

type Runtime = ReturnType<typeof startTestRuntime>;
async function invoke(runtime: Runtime, name: string, input: JsonValue) {
  const result = await runtime.tools.invoke(name, input);
  return JSON.parse(result.text) as ToolResult;
}
const submission = (key: string, workingFolder?: string, prompt = 'Report the folder') => ({
  agent: 'worker',
  prompt,
  idempotency_key: key,
  ...(workingFolder === undefined ? {} : { working_folder: workingFolder }),
});

async function submit(runtime: Runtime, args: JsonValue): Promise<AgentAcceptance> {
  const output = await invoke(runtime, 'agent_submit', args);
  if (output.status !== 'succeeded') throw new Error(JSON.stringify(output));
  return output.result as unknown as AgentAcceptance;
}
async function report(runtime: Runtime, taskId: TaskId) {
  await waitAgentTask(runtime.store, taskId, 'completed');
  return JSON.parse(runtime.agents.result(taskId).output) as { sessionId: string };
}

test('ambiguous names, files and missing paths never fall back to starting an agent', async () => {
  const f = fixture();
  f.configure();
  const runtime = f.start();
  expect(
    await invoke(runtime, 'agent_working_folder', { agent: 'worker', working_folder: 'Website' }),
  ).toMatchObject({
    status: 'succeeded',
    result: { selection: 'ambiguous', candidates: [f.first, f.second] },
  });
  for (const selection of [
    'Website',
    join(f.first, 'AGENTS.md'),
    join(f.root, 'missing'),
    'unknown-name',
  ]) {
    expect(await invoke(runtime, 'agent_submit', submission(selection, selection))).toMatchObject({
      status: 'failed',
    });
  }
  expect(f.processes()).toEqual([]);
  expect((await runtime.agents.tasks()).tasks).toEqual([]);

  for (const [selection, expected] of [
    ['DEFAULT', f.standard],
    ['conversation', f.cwd],
    [f.untrusted, f.untrusted],
  ] as const) {
    expect(
      await invoke(runtime, 'agent_working_folder', { agent: 'worker', working_folder: selection }),
    ).toMatchObject({ result: { selection: 'resolved', workingFolder: expected } });
  }
});

test('one conversation queues independent directories and shows the live task directory in permissions and status', async () => {
  const f = fixture();
  f.configure();
  const runtime = f.start();
  const a = await submit(runtime, submission('first', f.first, 'Hold for permission'));
  await waitAgentTask(runtime.store, a.taskId, 'waiting_input');
  const b = await submit(runtime, submission('second', f.second));
  const afterwards = await submit(runtime, submission('default'));
  await waitAgentTask(runtime.store, b.taskId, 'queued');
  await waitAgentTask(runtime.store, afterwards.taskId, 'queued');
  expect(a).toMatchObject({ workingFolder: f.first, executionRoute: 'agent_managed' });
  expect(f.processes()).toEqual([{ processFolder: f.first }]);
  const permission = runtime.inputs.list().find(({ taskId }) => taskId === a.taskId)!;
  expect(permission).toMatchObject({ workingFolder: f.first, approval: { context: f.first } });
  expect(await invoke(runtime, 'status', statusArgs(a.taskId))).toMatchObject({
    result: {
      workingFolder: f.first,
      executionRoute: 'agent_managed',
      state: 'waiting_input',
      canSteer: false,
      requests: [{ workingFolder: f.first }],
    },
  });
  const list = await invoke(runtime, 'status', statusArgs(null));
  const queued = (list.result as unknown as { tasks: AgentAcceptance[] }).tasks.find(
    ({ taskId }) => taskId === b.taskId,
  );
  expect(queued).toMatchObject({ workingFolder: f.second, state: 'queued' });
  expect(await submit(runtime, submission('second', f.second))).toEqual(b);
  expect(await invoke(runtime, 'agent_submit', submission('second', f.first))).toMatchObject({
    result: { error: 'Idempotency key reused for a different request' },
  });
  await runtime.inputs.answer({ requestId: permission.requestId, outcome: 'declined' });
  for (const [job, folder] of [
    [a, f.first],
    [b, f.second],
    [afterwards, f.standard],
  ] as const) {
    expect(await report(runtime, job.taskId)).toMatchObject({
      processFolder: folder,
      sessionFolder: folder,
      method: 'session/new',
      translatedRule: 'Translated rules in ' + f.standard,
      nativeRule: 'Native rules in ' + folder,
      explicitlyTrusted: folder !== f.standard,
    });
  }
  expect(f.processes()).toEqual(
    [f.first, f.second, f.standard].map((processFolder) => ({ processFolder })),
  );
  const sessionId = runtime.messages.ports.sessionId;
  expect(runtime.store.session(sessionId).folder).toBe(f.cwd);
  const history = runtime.store.conversations.history(sessionId);
  const trace = history.filter((entry) => entry.taskId === a.taskId && entry.toolEvent);
  expect(trace.map((entry) => entry.toolEvent)).toMatchObject([
    { kind: 'agent_call', workingFolder: f.first, executionRoute: 'agent_managed' },
    { kind: 'agent_result', workingFolder: f.first, executionRoute: 'agent_managed' },
  ]);
  expect(runtime.store.conversations.selected(f.first)).toBeUndefined();
  expect(runtime.store.conversations.selected(f.second)).toBeUndefined();
});

test('restart replays acceptance and resumption inherits the recorded folder across a new configured default', async () => {
  const f = fixture();
  f.configure();
  const runtime = f.start();
  const request = submission('untrusted', f.untrusted);
  const a = await submit(runtime, request);
  const observed = await report(runtime, a.taskId);
  expect(observed).toMatchObject({
    processFolder: f.untrusted,
    sessionFolder: f.untrusted,
    explicitlyTrusted: false,
  });
  const session = runtime.messages.ports.sessionId;
  runtime.close();

  f.configure('', f.second);
  const next = f.start();
  expect(next.messages.ports.sessionId).toBe(session);
  expect(await submit(next, request)).toEqual(a);
  expect((await next.agents.status(a.taskId)).workingFolder).toBe(f.untrusted);
  expect(
    await invoke(next, 'agent_working_folder', { agent: 'worker', resume_task_id: a.taskId }),
  ).toMatchObject({ result: { selection: 'resolved', workingFolder: f.untrusted } });
  const resume = { ...submission('continue'), resume_task_id: a.taskId };
  expect(await invoke(next, 'agent_submit', { ...resume, working_folder: f.second })).toMatchObject(
    { status: 'failed' },
  );
  expect(f.processes()).toHaveLength(1);
  const continued = await submit(next, resume);
  expect(await report(next, continued.taskId)).toMatchObject({
    method: 'session/load',
    processFolder: f.untrusted,
    sessionFolder: f.untrusted,
    sessionId: observed.sessionId,
  });
  const standard = await submit(next, submission('new'));
  expect(await report(next, standard.taskId)).toMatchObject({
    method: 'session/new',
    processFolder: f.second,
    sessionFolder: f.second,
  });
  expect(f.processes()).toHaveLength(3);
});

test('continuation keeps a configured session alias only while it points to the recorded task folder', async () => {
  const f = fixture();
  const alias = join(f.root, 'alias');
  symlinkSync(f.first, alias, 'dir');
  f.configure('', alias);
  const runtime = f.start();
  const first = await submit(runtime, submission('aliased-default'));
  expect(first.workingFolder).toBe(f.first);
  expect(await report(runtime, first.taskId)).toMatchObject({
    processFolder: f.first,
    sessionFolder: alias,
    explicitlyTrusted: true,
  });
  const resume = { ...submission('resume-alias', f.first), resume_task_id: first.taskId };
  const continued = await submit(runtime, resume);
  expect(await report(runtime, continued.taskId)).toMatchObject({
    method: 'session/load',
    processFolder: f.first,
    sessionFolder: alias,
  });
  unlinkSync(alias);
  symlinkSync(f.second, alias, 'dir');
  const moved = await submit(runtime, { ...resume, idempotency_key: 'moved-alias' });
  await waitAgentTask(runtime.store, moved.taskId, 'failed');
  expect(f.processes()).toHaveLength(2);
});

test('external jobs cannot preview or select a working directory', async () => {
  const f = fixture();
  f.configure('', f.standard, 'token');
  const headers = { Authorization: `Bearer ${createToken(f.options, 'fixture', true)}` };
  const runtime = f.start();
  const request = submission('outside', f.second);
  expect(
    (
      await rpc(
        runtime.url,
        'tools/call',
        { name: 'agent_working_folder', arguments: request },
        false,
        headers,
      )
    ).error,
  ).toBeDefined();
  expect(
    (
      await rpc(
        runtime.url,
        'tools/call',
        { name: 'agent_submit', arguments: request },
        false,
        headers,
      )
    ).error,
  ).toBeDefined();
  const rejected = await fetch(runtime.url + 'v1/agents/submit', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  expect(rejected.ok).toBe(false);
  expect(f.processes()).toEqual([]);
});

const gpt = `
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test-live"
transport="websocket"
responsesModel="test-backend"
`;
const gemini = `
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-3.1-flash-live-preview"
transport="websocket"
`;

for (const adapter of ['Gemini Live', 'GPT-Live Responses'] as const) {
  test(`${adapter} offers preview and forwards the selected folder to a live task`, async () => {
    const f = fixture();
    const google = geminiPeer();
    const openai = provider();
    const useGemini = adapter === 'Gemini Live';
    f.configure(useGemini ? gemini : gpt);
    writeFileSync(
      join(f.second, '.ovh', 'config.toml'),
      'config_version=1\n[profile]\nlanguage="fr-FR"\n',
    );
    const runtime = f.start({ liveSockets: useGemini ? google.factory : openai.factory });
    const settings = new URL('/v1/settings/live?catalog=false', runtime.url);
    const saved = await fetch(settings, {
      method: 'PUT',
      headers: { Origin: settings.origin },
      body: JSON.stringify({ scope: 'global', language: 'de-DE' }),
    });
    expect(saved.status).toBe(200);
    await client(runtime.url, cleanup);
    const setup = useGemini ? google.frames[0]?.setup : openai.requests[0]?.['session'];
    if (useGemini) {
      expect(setup).toMatchObject({
        generationConfig: { speechConfig: { languageCode: 'de-DE' } },
      });
    } else {
      expect(setup).toHaveProperty(
        'instructions',
        expect.stringContaining('Speak in the language "de-DE".'),
      );
      expect(setup).not.toHaveProperty('voice');
      expect(setup).not.toHaveProperty('language');
    }
    const offer = JSON.stringify(setup);
    expect(offer).toContain('"agent_working_folder"');
    expect(offer).toContain('"working_folder"');
    expect(offer).toContain('tell the user the folder before submitting');

    const call = async (id: string, name: string, args: JsonValue) => {
      if (useGemini) {
        const output = google.result(id);
        google.call({ id, name, args });
        return (await output).response.output;
      }
      const output = openai.result(id);
      openai.call(id, name, args);
      const value = JSON.parse((await output).item.output) as { external: ExternalEnvelope };
      return JSON.parse(value.external.text) as ToolResult;
    };
    expect(
      await call('ambiguous', 'agent_working_folder', {
        agent: 'worker',
        working_folder: 'website',
      }),
    ).toMatchObject({
      result: { selection: 'ambiguous', candidates: [f.first, f.second] },
    });
    expect(f.processes()).toEqual([]);
    const readback = await call('preview', 'agent_working_folder', {
      agent: 'worker',
      working_folder: f.second,
    });
    expect(readback).toMatchObject({ result: { selection: 'resolved', workingFolder: f.second } });
    const target = readback.result as { workingFolder: string };
    const result = await call(
      'submit',
      'agent_submit',
      submission('voice-job', target.workingFolder),
    );
    const accepted = result.result as unknown as AgentAcceptance;
    expect(accepted.workingFolder).toBe(f.second);
    expect(await report(runtime, accepted.taskId)).toMatchObject({
      processFolder: f.second,
      sessionFolder: f.second,
    });
    expect(await (await fetch(settings)).json()).toMatchObject({
      language: { value: 'de-DE', origin: 'global-settings' },
    });
  }, 12000);
}

test('typed messages resolve and submit a folder in the original conversation', async () => {
  const f = fixture();
  f.configure();
  const runtime = f.start({
    textModel: {
      turn(input): Promise<ModelStep> {
        expect(input.tools.find(({ name }) => name === 'agent_working_folder')).toBeDefined();
        if (input.exchanges.length === 0)
          return Promise.resolve({
            text: '',
            finish: 'tools',
            toolCalls: [
              {
                name: 'agent_working_folder',
                input: { agent: 'worker', working_folder: f.first },
              },
            ],
          });
        if (input.exchanges.length === 1) {
          expect(JSON.parse(input.exchanges[0]!.results[0]!.text)).toMatchObject({
            result: { workingFolder: f.first },
          });
          return Promise.resolve({
            text: `Working folder: ${f.first}`,
            finish: 'tools',
            toolCalls: [
              {
                name: 'agent_submit',
                input: submission('typed', f.first),
              },
            ],
          });
        }
        expect(JSON.parse(input.exchanges[1]!.results[0]!.text)).toMatchObject({
          result: { workingFolder: f.first },
        });
        return Promise.resolve({ text: 'Task accepted.', finish: 'stop', toolCalls: [] });
      },
    },
  });
  const session = runtime.store.session(runtime.messages.ports.sessionId);
  const response = await fetch(
    runtime.url + `v1/conversations/${session.conversationId}/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'typed-folder' },
      body: JSON.stringify({ text: 'Ask the worker to report the folder in ' + f.first }),
    },
  );
  expect(response.status).toBe(200);
  const message = (await response.json()) as TypedMessage;
  const finished = await until(() => {
    const current = runtime.store.typed.get(message.id);
    return current && !['queued', 'running'].includes(current.state) ? current : undefined;
  });
  expect(finished.state).toBe('completed');
  expect(finished.response).toContain(f.first);
  const [task] = (await runtime.agents.tasks()).tasks;
  expect(await report(runtime, task!.taskId)).toMatchObject({
    processFolder: f.first,
    sessionFolder: f.first,
  });
  expect(session.folder).toBe(f.cwd);
});

async function until<T>(read: () => T | undefined): Promise<T> {
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    const found = read();
    if (found !== undefined) return found;
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for fixture output');
}

test('GPT-Live Client delegation blocks a mixed submit, preserves the other result and waits for a matching choice', async () => {
  const f = fixture();
  const voice = provider();
  const names: string[] = [];
  f.configure(
    gpt +
      `delegation="client"
[profile.tools]
enabled=["agent_submit", "agent_list"]
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1/v1"
`,
  );
  const runtime = f.start({
    liveSockets: voice.factory,
    dispatcherModel: {
      turn(input): Promise<ModelStep> {
        if (!names.length) names.push(...input.tools.map(({ name }) => name));
        const context = JSON.parse(input.summary!.text) as {
          order: { text: string };
          folderChoice?: unknown;
        };
        if (context.order.text === 'How are you?') {
          expect(context).not.toHaveProperty('folderChoice');
          return Promise.resolve({ text: 'Doing well.', finish: 'stop', toolCalls: [] });
        }
        if (context.order.text === 'Run the tests in Website.')
          return Promise.resolve({
            text: '',
            finish: 'tools',
            toolCalls: [
              {
                name: 'agent_working_folder',
                input: { agent: 'worker', working_folder: 'Website' },
              },
              { name: 'agent_submit', input: submission('must-not-start') },
              { name: 'agent_list', input: {} },
            ],
          });
        expect(context.folderChoice).toMatchObject({
          order: { text: 'Run the tests in Website.' },
          candidates: [f.first, f.second],
          workingFolder: f.second,
        });
        if (input.exchanges.length === 0)
          return Promise.resolve({
            text: '',
            finish: 'tools',
            toolCalls: [
              {
                name: 'agent_working_folder',
                input: { agent: 'worker', working_folder: f.second },
              },
            ],
          });
        if (input.exchanges.length === 1) {
          expect(JSON.stringify(voice.requests)).toContain('working_folder_0_0');
          expect(f.processes()).toEqual([]);
          return Promise.resolve({
            text: '',
            finish: 'tools',
            toolCalls: [{ name: 'agent_submit', input: submission('selected', f.second) }],
          });
        }
        return Promise.resolve({ text: 'Task accepted.', finish: 'stop', toolCalls: [] });
      },
    },
  });
  await client(runtime.url, cleanup);
  const say = (text: string, id: string, start: number) => {
    voice.receive({
      type: 'session.input_transcript.delta',
      delta: text,
      start_ms: start,
      end_ms: start + 200,
    });
    voice.receive({
      type: 'session.delegation.created',
      delegation: { id, target: 'client' },
      offset_ms: start + 1000,
    });
  };
  const commentary = (id: string, eventPrefix = 'clarify_') =>
    until(() => {
      const parts = voice.requests.filter(
        (value) =>
          value['type'] === 'session.commentary.append' &&
          value['delegation_id'] === id &&
          String(value['event_id']).startsWith(eventPrefix),
      );
      if (!parts.length) return;
      const merged = parts
        .map(
          (value) =>
            (JSON.parse(String(value['content'])) as { external: ExternalEnvelope }).external.text,
        )
        .join('');
      try {
        return JSON.parse(merged) as {
          text?: string;
          results?: ExternalEnvelope[];
          workingFolder?: string;
        };
      } catch {
        return;
      }
    });
  say('Run the tests in Website.', 'initial', 0);
  const clarification = await commentary('initial');
  expect(names).toContain('agent_working_folder');
  expect(JSON.stringify(clarification)).toContain(f.first);
  expect(JSON.stringify(clarification)).toContain(f.second);
  expect(clarification.text).toBe(
    'Which working folder do you mean? first-project, second-project',
  );
  expect(JSON.stringify(clarification)).toContain('tool:agent_list');
  expect(JSON.stringify(clarification)).toContain('Tool is unavailable');
  expect(f.processes()).toEqual([]);
  say('How are you?', 'unrelated', 2000);
  expect(JSON.stringify(await commentary('unrelated'))).toContain('Doing well.');
  expect(f.processes()).toEqual([]);
  say('Run the tests in Website.', 'new-order', 4000);
  await commentary('new-order');
  say('Website', 'still-ambiguous', 6000);
  expect((await commentary('still-ambiguous')).text).toBe(clarification.text);
  expect(f.processes()).toEqual([]);
  say('Website in second-project', 'selection', 8000);
  const progress = await commentary('selection', 'working_folder_');
  expect(progress).toMatchObject({ workingFolder: f.second });
  await until(() => {
    const task = runtime.store.taskPage(runtime.messages.ports.sessionId, 10, 0).tasks[0];
    return task?.state === 'completed' ? task : undefined;
  });
  expect(f.processes()).toEqual([{ processFolder: f.second }]);
}, 15000);
