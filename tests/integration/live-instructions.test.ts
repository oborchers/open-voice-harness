import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { liveInstructionSize } from '../../packages/live/src/instruction-budget';
import { doctor } from '@ovh/server';
import type { LiveSocketEvents } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';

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
transport="websocket"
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

for (const language of ['English', 'German'] as const) {
  test(`the ${language} back-channel instructions fit the GPT-Live startup budget`, async () => {
    const peer = provider();
    const opts =
      language === 'English'
        ? options(gpt)
        : workspace(
            readFileSync('examples/german/profile.toml', 'utf8')
              .replace('config_version = 1', '')
              .replace('transport = "webrtc"', 'transport = "websocket"'),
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
  }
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
    socket.onopen = () =>
      socket.send(JSON.stringify({ type: 'hello', version: 1, newStart: true }));
    socket.onerror = () => reject(new Error('Voice client failed'));
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      const frame = JSON.parse(data) as { reason?: string; message: string };
      if (frame.reason === 'instructions_too_long') resolve(frame.message);
    };
  });
}

test('disabled reader fails before connecting and reports the rule path and measured size', async () => {
  const p = provider();
  const opts = options(gpt, '[profile.tools]\nenabled=[]');
  const path = join(opts.home, 'AGENTS.md');
  const rules = overflow(12000);
  put(path, rules);
  const connected = spyOn(p.factory, 'open');
  const app = start(opts, { liveSockets: p.factory });
  close.push(() => app.close());
  const message = await startupSignal(app.url);
  expect(message).toContain(`${path}: ${liveInstructionSize(gpt, rules)} estimated tokens`);
  expect(message).toContain(reader);
  expect(connected).not.toHaveBeenCalled();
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
