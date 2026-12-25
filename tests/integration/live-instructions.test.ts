import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { liveInstructionSize } from '../../packages/live/src/instruction-budget';
import { doctor, trust } from '@ovh/server';
import type { LiveSettings, LiveSocketEvents } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';
import { answerOffers } from '../fixtures/voice-offer';

const close: (() => unknown)[] = [];
afterEach(() => {
  for (const done of close.splice(0).reverse()) done();
  for (const done of cleanup.splice(0).reverse()) done();
});

const reader = 'read_live_instructions';
const gptLimit = 15564;
const geminiBudget = 131072;
const gpt = 'gpt-live';
const gemini = 'gemini-live';
const core = 'Keep answers brief and respect the caller.';
const overflow = (repeats: number) =>
  'Rule: consult the workspace policy before acting.\n'.repeat(repeats) + 'End of rules 🌍.';

function options(adapter: string, extra = '', prompt = core) {
  return workspace(`[profile]
prompt=${JSON.stringify(prompt)}
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
model="${adapter === gpt ? 'gpt-live-1.1' : 'gemini-4-live'}"
${adapter === gpt ? '' : 'transport = "websocket"'}
${adapter === gpt ? 'responsesModel="fixture"' : ''}
${extra}`);
}

type Page = { source: string; text: string; nextOffset: number | null };
async function recoverSource(get: (offset: number) => Promise<Page>) {
  let offset: number | null = 0;
  let text = '';
  while (offset !== null) {
    const page: Page = await get(offset);
    expect(page.source.endsWith('/AGENTS.md')).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(page.text)).length).toBeLessThanOrEqual(16384);
    if (page.nextOffset !== null) expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
    text += page.text;
  }
  return text;
}

test('GPT-Live appends trusted overflow after session start even with tools disabled', async () => {
  const p = provider();
  const opts = options(gpt, '[profile.tools]\nenabled=[]');
  const rules = overflow(1900);
  expect(liveInstructionSize(gpt, rules)).toBeGreaterThan(gptLimit);
  put(join(opts.home, 'AGENTS.md'), rules);
  const app = start(opts, { liveSockets: p.factory });
  close.push(() => app.close());
  await client(app.url, close);
  const session = p.requests[0]!['session'] as {
    instructions: string;
    delegation: { responses: { instructions: string; tools?: { name: string }[] } };
  };
  expect(liveInstructionSize(gpt, session.instructions)).toBeLessThanOrEqual(gptLimit);
  expect(session.instructions).toContain(core);
  expect(session.instructions).toContain('Wait for [End of startup instructions]');
  expect(session.delegation.responses.tools).toBeUndefined();
  expect(session.delegation.responses.instructions).toContain(rules);
  expect(session.delegation.responses.instructions).not.toContain(
    'Wait for [End of startup instructions]',
  );
  const packets = p.requests.filter((value) => value['type'] === 'session.instructions.append');
  const content = packets
    .map((part) => {
      expect(part['delegation_id']).toBeNull();
      const text = part['content'] as string;
      expect(liveInstructionSize(gpt, text)).toBeLessThanOrEqual(500);
      return text;
    })
    .join('');
  expect(content).toBe('[Instruction source 1]\n' + rules + '\n[End of startup instructions]');
});

const workspaceRules = (count: number, header = 'RULE_A') =>
  header +
  '\n' +
  'Use the established workflow for this workspace.\n'.repeat(count) +
  '\nENDMARKER';
const clientDelegation = `delegation="client"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture-dispatcher"
base_url="http://127.0.0.1:1/v1"`;

function gptWorkspace(delegation: 'responses' | 'client', extra = '') {
  const opts = options(gpt, (delegation === 'client' ? clientDelegation + '\n' : '') + extra);
  trust(opts);
  return opts;
}

for (const delegation of ['responses', 'client'] as const) {
  for (const lines of [6500, 15500]) {
    test(`WebSocket starts twice with ${lines} rule lines and ${delegation} delegation`, async () => {
      const p = provider();
      const opts = gptWorkspace(delegation);
      const path = join(opts.cwd, 'AGENTS.md');
      const original = workspaceRules(lines);
      const updated = workspaceRules(lines, 'RULE_B');
      put(path, original);
      const app = start(opts, { liveSockets: p.factory });
      close.push(() => app.close());

      const useReader = delegation === 'responses' || lines === 15500;
      for (const rules of [original, updated]) {
        const requestStart = p.requests.length;
        const call = await client(app.url, close);
        const frames = p.requests.slice(requestStart);
        expect(frames.filter((frame) => frame['type'] === 'session.start')).toHaveLength(1);
        const session = frames[0]!['session'] as {
          instructions: string;
          delegation: { type: string; responses?: { tools: { name: string }[] } };
        };
        expect(session.delegation.type).toBe(delegation);
        expect(session.instructions.includes(reader)).toBe(useReader);
        if (delegation === 'responses')
          expect(session.delegation.responses?.tools.map(({ name }) => name)).toContain(reader);
        const appended = frames
          .filter((frame) => frame['type'] === 'session.instructions.append')
          .map((frame) => frame['content'])
          .join('');
        // A reload during the call must keep its reader bound to the original snapshot.
        put(path, updated);
        const reload = await fetch(new URL('/v1/settings/instructions', app.url), {
          method: 'POST',
        });
        expect(reload.status).toBe(200);
        if (useReader) {
          expect(appended).toBe('');
          expect(
            await recoverSource((offset) => readGptPage(p, app, delegation, requestStart, offset)),
          ).toBe(rules);
        } else {
          expect(appended).toBe(`[Instruction source 1]\n${rules}\n[End of startup instructions]`);
        }
        call.ws.send(JSON.stringify({ type: 'finish' }));
        await call.closed;
      }
      expect(app.store.events(0).filter((event) => event.type === 'provider.retry')).toEqual([]);
    });
  }
}

async function readGptPage(
  peer: ReturnType<typeof provider>,
  app: ReturnType<typeof start>,
  delegation: 'responses' | 'client',
  callStart: number,
  offset: number,
): Promise<Page> {
  const input = { source: 1, offset };
  if (delegation === 'client') return outcome(await app.tools.invoke(reader, input)).result as Page;
  const id = `call-${callStart}-page-${offset}`;
  const result = peer.result(id);
  peer.call(id, reader, input);
  const { item } = await result;
  const { external } = JSON.parse(item.output) as { external: { text: string } };
  return outcome(external).result as Page;
}

for (const language of ['English', 'German'] as const) {
  test(`the ${language} back-channel instructions fit the GPT-Live startup budget`, async () => {
    const peer = provider();
    const opts =
      language === 'English'
        ? options(gpt)
        : workspace(
            readFileSync('examples/german/profile.toml', 'utf8').replace('config_version = 1', ''),
          );
    const app = start(opts, { liveSockets: peer.factory });
    close.push(() => app.close());
    await client(app.url, close);
    const session = peer.requests.find((value) => value['type'] === 'session.start')?.[
      'session'
    ] as {
      instructions: string;
      delegation: object;
    };
    const instructions = app.config.values.profile.strings['backchannel_instructions']!;
    expect(instructions).toContain('message_defer');
    expect(instructions).toContain('message_resume');
    if (language === 'German')
      expect(session.instructions).toContain('Speak in the language "de-DE".');
    else expect(session.instructions).not.toContain('Speak in the language');
    expect(session.instructions).toContain(instructions);
    expect(session.instructions).toContain(
      language === 'German'
        ? 'Ein leeres Zeitfenster sagt nichts über frühere Arbeit'
        : 'empty recent window proves nothing about earlier work',
    );
    expect(liveInstructionSize(gpt, session.instructions)).toBeLessThanOrEqual(gptLimit);
  });
}

test('default GPT-Live voice and delegated model input requires proof for the target task', async () => {
  const peer = provider();
  const app = start(options(gpt), { liveSockets: peer.factory });
  close.push(() => app.close());
  await client(app.url, close);
  const session = peer.requests[0]!['session'] as {
    instructions: string;
    delegation: { responses: { instructions: string } };
  };
  for (const instructions of [session.instructions, session.delegation.responses.instructions]) {
    expect(instructions).not.toContain('Use agent_steer for follow-ups to the existing task.');
    expect(instructions).toContain('canSteer is true for that task');
    expect(instructions).toContain('empty recent window proves nothing about earlier work');
  }
  // Only the backend can call a tool, so only it gets the rules for calling them.
  expect(session.instructions).toContain('You cannot call any of them yourself');
  expect(session.instructions).not.toContain('Callable tools at the start of this call');
  expect(session.delegation.responses.instructions).toContain('Callable tools at the start');
  expect(session.delegation.responses.instructions).not.toContain('any of them yourself');
});

function geminiPeer() {
  let events!: LiveSocketEvents;
  const sent: Record<string, unknown>[] = [];
  let respond: (value: object) => void = () => {};
  return {
    sent,
    factory: {
      open(connection: LiveSocketEvents) {
        events = connection;
        queueMicrotask(() => events.open());
        return {
          send(raw: string) {
            const frame = JSON.parse(raw) as Record<string, unknown>;
            sent.push(frame);
            if (frame['setup']) events.message(JSON.stringify({ setupComplete: {} }));
            if (frame['toolResponse']) respond(frame);
            return true;
          },
          close() {},
        };
      },
    },
    page(source: number, offset: number) {
      return new Promise<object>((resolve) => {
        respond = resolve;
        events.message(
          JSON.stringify({
            toolCall: {
              functionCalls: [{ id: `page-${offset}`, name: reader, args: { source, offset } }],
            },
          }),
        );
      });
    },
  };
}

test('Gemini is selectable with existing conversation rules and no profile prompt', async () => {
  const peer = geminiPeer();
  const opts = workspace(`[profile]
language="de-DE"
[profile.live]
adapter="fake"
[profile.tools]
enabled=["status"]`);
  const trustedRule = 'Confirm the delivery address before ordering supplies.';
  put(join(opts.home, 'AGENTS.md'), trustedRule);
  const app = start(opts, {
    liveSockets: peer.factory,
    liveModelGet: (url) =>
      Promise.resolve(
        url.includes('googleapis')
          ? {
              models: [
                {
                  name: 'models/gemini-live-1',
                  supportedGenerationMethods: ['bidiGenerateContent'],
                },
              ],
            }
          : { data: [] },
      ),
  });
  close.push(() => app.close());
  const settings = new URL('/v1/settings/live', app.url);
  const available = (await (await fetch(settings)).json()) as LiveSettings;
  expect(available.adapters.find(({ descriptor }) => descriptor.id === gemini)).toMatchObject({
    selectable: true,
    issues: [],
  });
  const selected = await fetch(settings, {
    method: 'PUT',
    headers: { Origin: settings.origin },
    body: JSON.stringify({ adapter: gemini }),
  });
  expect(selected.status).toBe(200);
  expect(((await selected.json()) as LiveSettings).selected).toBe(gemini);
  expect(peer.sent).toEqual([]);
  await client(app.url, close);
  const setup = peer.sent[0]!['setup'] as {
    model: string;
    systemInstruction: { parts: { text: string }[] };
    generationConfig: { speechConfig: { languageCode: string } };
    tools: { functionDeclarations: { name: string }[] }[];
  };
  expect(setup.model).toBe('models/gemini-live-1');
  expect(setup.generationConfig.speechConfig.languageCode).toBe('de-DE');
  const instructions = setup.systemInstruction.parts.map(({ text }) => text).join('\n');
  expect(instructions).toContain(trustedRule);
  expect(instructions).toContain('Speak in the language "de-DE".');
  expect(setup.tools[0]!.functionDeclarations.map(({ name }) => name)).toContain('status');
});

test('Gemini starts with default instructions and no custom profile text or rule files', async () => {
  const peer = geminiPeer();
  const app = start(workspace('[profile.live]\nadapter="gemini-live"'), {
    liveSockets: peer.factory,
  });
  close.push(() => app.close());
  await client(app.url, close);
  const setup = peer.sent[0]!['setup'] as {
    systemInstruction: { parts: { text: string }[] };
  };
  const instructions = setup.systemInstruction.parts.map(({ text }) => text).join('\n');
  expect(instructions).toContain('canSteer is true for that task');
  expect(instructions).toContain('empty recent window proves nothing about earlier work');
  expect(instructions).not.toContain('Speak in the language');
});

test('Gemini sends core system instructions and returns referenced rule pages through native tools', async () => {
  const p = geminiPeer();
  const opts = options(gemini);
  const rules = overflow(15000);
  expect(liveInstructionSize(gemini, rules)).toBeGreaterThan(geminiBudget);
  put(join(opts.home, 'AGENTS.md'), rules);
  const app = start(opts, { liveSockets: p.factory });
  close.push(() => app.close());
  const firstCall = await client(app.url, close);
  const setup = p.sent[0]!['setup'] as {
    systemInstruction: { parts: { text: string }[] };
    tools: { functionDeclarations: { name: string }[] }[];
  };
  const instructions = setup.systemInstruction.parts.map(({ text }) => text).join('');
  expect(liveInstructionSize(gemini, instructions)).toBeLessThan(geminiBudget);
  expect(instructions).toContain(core);
  expect(instructions).toContain('canSteer is true for that task');
  expect(instructions).toContain('empty recent window proves nothing about earlier work');
  expect(instructions).toContain('[Instruction source 1:');
  expect(instructions).toContain(reader);
  expect(setup.tools[0]!.functionDeclarations.map(({ name }) => name)).toContain(reader);
  const updatedRules = 'Reloaded rule.\n' + rules;
  put(join(opts.home, 'AGENTS.md'), updatedRules);
  const reload = await fetch(new URL('/v1/settings/instructions', app.url), { method: 'POST' });
  expect(reload.status).toBe(200);
  const result = (await p.page(1, 0)) as {
    toolResponse: {
      functionResponses: { response: { output: { status: string; result: Page } } }[];
    };
  };
  const first = result.toolResponse.functionResponses[0]!.response.output;
  expect(first.status).toBe('succeeded');
  expect(first.result.text.length).toBeGreaterThan(8000);
  expect(first.result.text).toBe(rules.slice(0, first.result.nextOffset!));
  expect(
    await recoverSource(async (offset) => {
      const reply = outcome(await app.tools.invoke(reader, { source: 1, offset }));
      expect(reply.status).toBe('succeeded');
      return reply.result as Page;
    }),
  ).toBe(rules);
  firstCall.ws.send(JSON.stringify({ type: 'finish' }));
  await firstCall.closed;
  await client(app.url, close);
  expect(
    await recoverSource(async (offset) => {
      const reply = outcome(await app.tools.invoke(reader, { source: 1, offset }));
      expect(reply.status).toBe('succeeded');
      return reply.result as Page;
    }),
  ).toBe(updatedRules);
});

function startupSignal(url: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = new WebSocket(url.replace('http:', 'ws:') + 'v1/audio', 'ovh.audio.v1');
    close.push(() => socket.close());
    answerOffers(socket);
    socket.onopen = () =>
      socket.send(
        JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }),
      );
    socket.onerror = () => reject(new Error('Voice client failed'));
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      const frame = JSON.parse(data) as { reason?: string; message: string };
      if (frame.reason === 'instructions_too_long') resolve(frame.message);
    };
  });
}

test('disabled reader stops once and reports the rule path and full startup cost', async () => {
  const p = provider();
  const opts = gptWorkspace('responses', '[profile.tools]\nenabled=[]');
  const path = join(opts.cwd, 'AGENTS.md');
  const rules = workspaceRules(6500);
  put(path, rules);
  const connected = spyOn(p.factory, 'open');
  const app = start(opts, { liveSockets: p.factory });
  close.push(() => app.close());
  const message = await startupSignal(app.url);
  expect(message).toContain('startup context budget 108800');
  expect(message).toContain(`${path}: ${liveInstructionSize(gpt, rules)} estimated tokens`);
  expect(message).toContain(reader);
  expect(connected).not.toHaveBeenCalled();
  expect(app.store.events(0).filter((event) => event.type === 'provider.retry')).toEqual([]);
});

test('doctor matches GPT-Live startup delivery with or without Responses and the reader', async () => {
  const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(null, { status: 401 }),
  );
  close.push(() => fetchMock.mockRestore());
  for (const { mode, allowReader, status, guidance } of [
    { mode: 'responses', allowReader: true, status: 'WARN', guidance: 'read them on demand' },
    { mode: 'client', allowReader: true, status: 'WARN', guidance: 'receive them after startup' },
    { mode: 'responses', allowReader: false, status: 'FAIL', guidance: 'startup context budget' },
  ] as const) {
    const opts = gptWorkspace(mode, allowReader ? '' : '[profile.tools]\nenabled=[]');
    const path = join(opts.cwd, 'AGENTS.md');
    put(path, workspaceRules(6500));
    const check = (await doctor(opts)).find(({ message }) => message.includes(path));
    expect(check?.status).toBe(status);
    expect(check?.message).toContain(guidance);
  }
});

test('doctor warns on overflow and identifies a core profile prompt that cannot fit', async () => {
  const longPrompt = overflow(1900);
  const opts = options(gpt);
  const path = join(opts.home, 'AGENTS.md');
  put(path, longPrompt);
  const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(null, { status: 401 }),
  );
  close.push(() => fetchMock.mockRestore());
  const warnings = (await doctor(opts)).filter(({ status }) => status === 'WARN');
  expect(warnings.map(({ message }) => message).join('\n')).toContain(path);
  const oversized = options(gpt, '', longPrompt);
  const failures = (await doctor(oversized)).filter(({ status }) => status === 'FAIL');
  expect(failures.map(({ message }) => message).join('\n')).toContain(
    `${join(oversized.home, 'config.toml')} (profile.prompt):`,
  );
});
