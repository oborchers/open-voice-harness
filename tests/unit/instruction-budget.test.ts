import { geminiContextLimit } from '../../packages/live/src/gemini-models';
import { expect, test } from 'bun:test';
import { effectiveConfig, profileText } from '@ovh/core';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { GeminiLive, GptLive } from '@ovh/live';
import {
  gptStartupInstructionBudget,
  liveCanReadInstructions,
  liveInstructionSize,
  startupInstructionBudget,
} from '../../packages/live/src/instruction-budget';
import { resolvedLive } from '../live/configured-adapter';
import { virtualTime } from './time';

test('startup continuation sends after the provider starts and before the relay is ready', () => {
  const trace: string[] = [];
  const packets: string[] = [];
  const socket: LiveSocketFactory = {
    open(events) {
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const frame = JSON.parse(raw) as { type: string; content?: string };
          trace.push(frame.type);
          if (frame.type === 'session.start') {
            trace.push('session.started');
            events.message(JSON.stringify({ type: 'session.started' }));
          }
          if (frame.content) packets.push(frame.content);
          return true;
        },
        close() {},
      };
    },
  };
  const overflow = 'Keep this project rule. '.repeat(400);
  const live = new GptLive(socket);
  live.subscribe((event) => {
    if (event.type === 'ready') trace.push('ready');
  });
  live.connect({
    model: 'gpt-live-1.1',
    options: { backendModel: 'fixture' },
    instructions: profileText('Core prompt'),
    instructionOverflow: profileText(overflow),
    history: [],
    providerGen: 1,
  });
  return Promise.resolve().then(() => {
    expect(packets.length).toBeGreaterThan(1);
    expect(trace).toEqual([
      'session.start',
      'session.started',
      ...packets.map(() => 'session.instructions.append'),
      'ready',
    ]);
    expect(packets.join('')).toBe(overflow);
    live.close();
  });
});

test('Gemini reserves conversation space and subtracts the native declaration payload', () => {
  const prompt = 'Follow this instruction. '.repeat(27000);
  const limit = startupInstructionBudget('gemini-live', geminiContextLimit, []);
  expect(limit).toBe(Math.floor(131072 * 0.85));
  const tools = [
    {
      name: 'read_fixture',
      description: 'Read details from the fixture.',
      parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
    },
  ];
  expect(startupInstructionBudget('gemini-live', geminiContextLimit, tools, 0.7)).toBeLessThan(
    Math.floor(131072 * 0.7),
  );
  expect(liveInstructionSize('gemini-live', prompt)).toBeGreaterThan(limit);
  expect(liveInstructionSize('gemini-live', prompt)).toBeLessThan(geminiContextLimit);
  const live = new GeminiLive(
    {
      open() {
        throw new Error('Socket must not open');
      },
    },
    virtualTime().scheduler,
  );
  expect(() =>
    live.connect({
      instructions: profileText(prompt),
      history: [],
      model: 'gemini-4-live',
      providerGen: 0,
      tools,
    }),
  ).toThrow(LiveConnectionRejected);
});

test('GPT-Live blocks an oversized direct startup and respects delegation tool restrictions', () => {
  const input = {
    instructions: profileText('Read this rule. '.repeat(5000)),
    history: [],
    providerGen: 0,
    model: 'gpt-live-1',
    options: { backendModel: 'fixture' },
  };
  expect(liveInstructionSize('gpt-live', input.instructions)).toBeGreaterThan(
    gptStartupInstructionBudget,
  );
  expect(() =>
    new GptLive({
      open() {
        throw new Error('Socket must not open');
      },
    }).connect(input),
  ).toThrow(LiveConnectionRejected);
  const reader = 'read_live_instructions';
  const config = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          profile: {
            live: {
              adapter: 'gpt-live',
              adapters: {
                'gpt-live': {
                  transport: 'websocket',
                  model: 'gpt-live-1',
                  responsesModel: 'fixture',
                },
              },
            },
          },
        },
      },
    ],
    false,
  );
  const base = resolvedLive(config.values.profile);
  expect(liveCanReadInstructions('gpt-live', { ...base, offerTools: false }, reader)).toBe(false);
  for (const [choice, allowed] of [
    ['none', false],
    [{ type: 'web_search' }, false],
    [{ type: 'function', name: 'another_tool' }, false],
    [{ type: 'function', name: reader }, true],
  ] as const) {
    const narrower = {
      ...base,
      connection: {
        ...base.connection,
        options: {
          backendModel: 'fixture',
          provider: { responses: { tool_choice: choice } },
        },
      },
    };
    expect(liveCanReadInstructions('gpt-live', narrower, reader)).toBe(allowed);
  }
  expect(
    liveCanReadInstructions(
      'gpt-live',
      { ...base, connection: { options: { delegation: 'client' } } },
      reader,
    ),
  ).toBe(true);
});
