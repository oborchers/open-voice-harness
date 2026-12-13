import { afterEach, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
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
const gptLimit = 16384;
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
    expect(page.text.length).toBeLessThanOrEqual(513);
    if (page.nextOffset !== null) expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
    text += page.text;
  }
  return text;
}

test('GPT-Live bounds real startup instructions and offers every byte of a long rule', async () => {
  const p = provider();
  const opts = options(gpt);
  const rules = overflow(1900);
  expect(liveInstructionSize(gpt, rules)).toBeGreaterThan(gptLimit);
  put(join(opts.home, 'AGENTS.md'), rules);
  const app = start(opts, { liveSockets: p.factory });
  close.push(() => app.close());
  await client(app.url, close);
  const session = p.requests.find((value) => value['type'] === 'session.start')!['session'] as {
    instructions: string;
    delegation: { responses: { tools: { name: string }[] } };
  };
  expect(liveInstructionSize(gpt, session.instructions)).toBeLessThanOrEqual(gptLimit);
  expect(session.instructions).toContain(core);
  expect(session.instructions).toContain(`Read source 1 with ${reader}`);
  expect(session.delegation.responses.tools.map(({ name }) => name)).toContain(reader);
  const reply = p.result('first-page');
  p.call('first-page', reader, { source: 1, offset: 0 });
  expect((await reply).item.output).toContain(rules.slice(0, 40));
  expect(
    await recoverSource(async (offset) => {
      const result = outcome(await app.tools.invoke(reader, { source: 1, offset }));
      expect(result.status).toBe('succeeded');
      return result.result as Page;
    }),
  ).toBe(rules);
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
  await client(app.url, close);
  const setup = p.sent[0]!['setup'] as {
    systemInstruction: { parts: { text: string }[] };
    tools: { functionDeclarations: { name: string }[] }[];
  };
  const instructions = setup.systemInstruction.parts.map(({ text }) => text).join('');
  expect(liveInstructionSize(gemini, instructions)).toBeLessThan(geminiBudget);
  expect(instructions).toContain(core);
  expect(instructions).toContain(`Read source 1 with ${reader}`);
  expect(setup.tools[0]!.functionDeclarations.map(({ name }) => name)).toContain(reader);
  const result = (await p.page(1, 0)) as {
    toolResponse: {
      functionResponses: { response: { output: { status: string; result: Page } } }[];
    };
  };
  expect(result.toolResponse.functionResponses[0]!.response.output).toMatchObject({
    status: 'succeeded',
    result: { text: rules.slice(0, 512), nextOffset: 512 },
  });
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
  const rules = overflow(1900);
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
