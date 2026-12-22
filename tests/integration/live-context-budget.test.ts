import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { JsonValue } from '@ovh/core/contracts';
import { countAppendTokens, preloadTokenizer } from '../../packages/live/src/gpt-injection';
import { statusArgs } from '../fixtures/tool-args';
import { cleanup, httpPeer, launch, outcome, put, workspace } from './mcp-helpers';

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
    result: () => ({ content: [{ type: 'text', text: words(++served, 40_000) }] }),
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
    return value.result as Result;
  };
  return { step, steps };
}

test('a long hosted call with large catalogs and results stays well below the minute limit', async () => {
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
  expect(Math.max(...steps)).toBeLessThan(100_000);
}, 60_000);

test('only the last named tools keep a declaration and every other one stays callable', async () => {
  preloadTokenizer();
  const opts = workspace();
  const catalog = tools.slice(0, 40);
  let offered = catalog.slice(0, 20);
  const peer = httpPeer({ listTools: () => ({ tools: offered }) });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const declared = () =>
    app.tools
      .definitions()
      .map(({ name }) => name)
      .filter((name) => name.startsWith('remote__'));
  await app.mcp.discover('remote');
  expect(declared()).toEqual([]);
  for (let index = 0; index < 20; index++)
    await app.mcp.discover('remote', undefined, undefined, [`tool_${index}`, 'missing']);
  expect(declared().length).toBeLessThanOrEqual(16);
  expect(declared()).toContain('remote__tool_19');
  expect(declared()).not.toContain('remote__tool_0');
  const evicted = await app.tools.invoke('remote__tool_0', { query: '', limit: '1', cursor: '' });
  expect(outcome(evicted).status).toBe('succeeded');
  // A catalog without the named tools frees their slots for a reload.
  offered = catalog.slice(20, 40);
  await app.mcp.reload('remote', new AbortController().signal);
  expect(declared()).toContain('remote__tool_20');
  // A fresh catalog page keeps what was named.
  offered = catalog;
  await app.mcp.discover('remote');
  await app.mcp.discover('remote', undefined, undefined, ['tool_19']);
  await app.mcp.discover('remote');
  expect(declared()).toContain('remote__tool_19');
}, 60_000);

test('a catalog read in pages also frees the slots of removed tools', async () => {
  const opts = workspace();
  let pages = [tools.slice(0, 16)];
  const peer = httpPeer({
    listTools: (cursor) => {
      const at = Number(cursor ?? 0);
      return { tools: pages[at]!, ...(pages[at + 1] ? { nextCursor: String(at + 1) } : {}) };
    },
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const named = tools.slice(0, 16).map(({ name }) => name);
  await app.mcp.discover('remote', undefined, undefined, named);
  pages = [tools.slice(16, 18), tools.slice(18, 20)];
  await app.mcp.discover('remote');
  await app.mcp.discover('remote', undefined, '1');
  await app.mcp.reload('remote', new AbortController().signal);
  const declared = app.tools.definitions().map(({ name }) => name);
  expect(declared).toContain('remote__tool_19');
}, 60_000);
