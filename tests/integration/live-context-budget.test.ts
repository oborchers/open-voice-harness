import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { JsonValue } from '@ovh/core/contracts';
import { countAppendTokens, preloadTokenizer } from '../../packages/live/src/gpt-injection';
import { statusArgs } from '../fixtures/tool-args';
import { cleanup, httpPeer, launch, outcome, put, workspace, loaded } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

const words = (seed: number, chars: number) =>
  Array.from(
    { length: Math.ceil(chars / 34) },
    (_, row) => `record ${seed}-${row} state open team-${row % 7}; `,
  )
    .join('')
    .slice(0, chars);

const tools = Array.from({ length: 200 }, (_, index) => ({
  name: `tool_${index}`,
  description: `Reads synthetic record set ${index}. ${words(index, 700)}`,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['query', 'limit', 'cursor'],
    properties: Object.fromEntries(
      ['query', 'limit', 'cursor'].map((key) => [
        key,
        { type: 'string', description: words(index, 200) },
      ]),
    ),
  },
}));

type Result = {
  result?: Result;
  resultId?: string;
  nextOffset?: number | null;
  tools?: unknown[];
};

/** A hosted backend keeps every tool argument and output for the rest of the session. */
function hostedCall() {
  preloadTokenizer();
  const opts = workspace();
  let served = 0;
  const peer = httpPeer({
    tools,
    result: () => ({ content: [{ type: 'text', text: words(++served, 600) }] }),
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const steps: number[] = [];
  let history = 0;
  const step = async (name: string, input: Record<string, JsonValue>) => {
    const envelope = await app.tools.invoke(name, input);
    history += countAppendTokens(JSON.stringify(input)) + countAppendTokens(envelope.text);
    steps.push(history + countAppendTokens(JSON.stringify(app.tools.definitions())));
    const value = outcome(envelope);
    expect(value.status).toBe('succeeded');
    return value.result as unknown as Result;
  };
  return { step, steps };
}

test('a catalog of 200 described tools reaches a long hosted call as a short list', async () => {
  const { step, steps } = hostedCall();
  const list = await step('mcp_discover', { server: 'remote', cursor: null });
  // The backend reads whatever the discovery hands out in pages.
  for (let page = list; typeof page.nextOffset === 'number';)
    page = await step('status', statusArgs(page.resultId!, { offset: page.nextOffset }));
  await step('mcp_discover', {
    server: 'remote',
    cursor: null,
    tools: ['remote__tool_1', 'remote__tool_2'],
  });
  for (let index = 0; index < 60; index++)
    await step('mcp_call', {
      name: `remote__tool_${1 + (index % 2)}`,
      arguments: JSON.stringify({ query: `q${index}`, limit: '5', cursor: '' }),
    });
  console.log(
    'tokens per step',
    JSON.stringify([1, 2, 10, 30, steps.length].map((at) => [at, steps[at - 1]])),
  );
  expect(Math.max(...steps)).toBeLessThan(50_000);
}, 60_000);

test('looked-up tools are declared newest first within the byte budget, others stay callable', async () => {
  preloadTokenizer();
  const opts = workspace();
  const catalog = tools.slice(0, 40);
  let offered = catalog.slice(0, 30);
  const peer = httpPeer({ listTools: () => ({ tools: offered }) });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const declarations = () =>
    app.tools.definitions().filter(({ name }) => name.startsWith('remote__'));
  const declared = () => declarations().map(({ name }) => name);
  await loaded(app, 'remote');
  // The whole catalog does not fit, so none of it is declared on its own.
  expect(declared()).toEqual([]);
  for (let index = 0; index < 30; index++)
    await app.mcp.discover('remote', undefined, undefined, [`tool_${index}`, 'missing']);
  expect(Buffer.byteLength(JSON.stringify(declarations()))).toBeLessThanOrEqual(33_000);
  expect(declared()).toContain('remote__tool_29');
  expect(declared()).not.toContain('remote__tool_0');
  const evicted = await app.tools.invoke('remote__tool_0', { query: '', limit: '1', cursor: '' });
  expect(outcome(evicted).status).toBe('succeeded');
  // A catalog that fits is declared whole.
  offered = catalog.slice(30, 35);
  await app.mcp.reload('remote', new AbortController().signal);
  expect(declared()).toHaveLength(5);
  // Reading the pages again keeps what was looked up.
  offered = catalog;
  await app.mcp.discover('remote');
  await app.mcp.discover('remote', undefined, undefined, ['tool_19']);
  await app.mcp.discover('remote');
  expect(declared()).toContain('remote__tool_19');
}, 60_000);
