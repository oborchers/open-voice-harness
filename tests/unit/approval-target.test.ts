import invalidCommands from '../fixtures/approval-commands.json';
import { expect, test } from 'bun:test';
import { approvalTarget } from '../../packages/server/src/platform/approval-target';
import type { JsonValue } from '@ovh/core/contracts';
import { scriptedAgent, launch, submission } from './agent-helper';

const pattern = (kind: string, rawInput: JsonValue, cwd = '/work') =>
  approvalTarget({ kind, rawInput }, cwd);

test('execute patterns bind program and first subcommand, with an explicit working folder', () => {
  expect(pattern('execute', { command: 'bun test a' })).toEqual({
    action: 'execute',
    target: 'bun test',
    context: '/work',
  });
  expect(pattern('execute', { command: ' bun   test b ', cwd: '/work/.' })).toEqual(
    pattern('execute', { command: 'bun test a' }),
  );
  expect(pattern('execute', { command: 'git status --short' })?.target).toBe('git status');
  for (const command of invalidCommands) {
    expect(pattern('execute', { command })).toBeUndefined();
  }
  expect(pattern('execute', { command: 'bun test', cwd: '/elsewhere' })).toBeUndefined();
  expect(pattern('execute', { command: 'bun test' }, 'relative')).toBeUndefined();
});

test('known subcommand CLIs can be extended explicitly, while forwarding subcommands stay once', () => {
  for (const command of [
    'git status',
    'bun test a',
    'npm test',
    'pnpm test',
    'yarn test',
    'cargo test',
    'go test',
    'gh issue list',
    'uv sync',
  ]) {
    expect(pattern('execute', { command })).toBeDefined();
  }
  expect(pattern('execute', { command: 'custom inspect a' })).toBeUndefined();
  expect(
    approvalTarget({ kind: 'execute', rawInput: { command: 'custom inspect a' } }, '/work', [
      'custom',
    ])?.target,
  ).toBe('custom inspect');
  expect(
    approvalTarget({ kind: 'execute', rawInput: { command: 'custom exec a' } }, '/work', [
      'custom',
    ]),
  ).toBeUndefined();
});

test('package installation permissions bind the entire command including the package target', () => {
  for (const command of [
    'npm install package-a',
    'npm i package-a',
    'bun add package-a',
    'npm ci',
    'npm update package-a',
    'pnpm upgrade package-a',
    'uv pip install package-a',
    'cargo install package-a',
    'go install package-a',
    'gh extension install package-a',
  ]) {
    expect(pattern('execute', { command })?.target).toBe(command);
    expect(pattern('execute', { command: command + ' package-b' })?.target).not.toBe(command);
  }
});

test('read and edit patterns resolve existing ancestors inside the working folder', () => {
  const cwd = process.cwd();
  const path = 'tests/fixtures/approval-commands.json';
  expect(pattern('read', { path: 'tests/unit/../fixtures/approval-commands.json' }, cwd)).toEqual({
    action: 'read',
    target: `${cwd}/${path}`,
    context: cwd,
  });
  expect(pattern('edit', { file_path: `${cwd}/${path}` }, cwd)?.action).toBe('edit');
  expect(pattern('read', { path: `${cwd}/${path}` }, '/')?.target).toBe(`${cwd}/${path}`);
  expect(pattern('edit', { path: 'not-yet-created/nested/file.ts' }, cwd)?.target).toBe(
    `${cwd}/not-yet-created/nested/file.ts`,
  );
  for (const path of ['../other/file', '/work-other/file', cwd, '/work/..', '', 'a\0b']) {
    expect(pattern('read', { path }, cwd)).toBeUndefined();
  }
  expect(pattern('read', { path: 'a' }, '/missing-root-for-ovh')).toBeUndefined();
});

test('fetch uses the host, MCP uses server and tool, unknown actions stay once', () => {
  expect(pattern('fetch', { url: 'https://EXAMPLE.test/a' })?.target).toBe('example.test');
  expect(pattern('fetch', { url: 'https://example.test/b' })).toEqual(
    pattern('fetch', { url: 'https://example.test/a' }),
  );
  expect(pattern('fetch', { url: 'http://example.test:8080/a' })?.target).toBe('example.test:8080');
  expect(pattern('fetch', { url: 'file:///work/a' })).toBeUndefined();
  expect(pattern('fetch', { url: 'invalid' })).toBeUndefined();
  expect(pattern('mcp', { server: 'catalog', tool: 'lookup', args: { id: 1 } })?.target).toBe(
    '["catalog","lookup"]',
  );
  expect(pattern('mcp', { tool: 'lookup' })).toBeUndefined();
  expect(pattern('mcp', { server: 'catalog' })).toBeUndefined();
  expect(approvalTarget({ kind: 'other', name: 'mcp__catalog__lookup' }, '/work')?.target).toBe(
    '["catalog","lookup"]',
  );
  expect(
    approvalTarget(
      { kind: 'other', _meta: { claudeCode: { toolName: 'mcp__my_server__lookup_item' } } },
      '/work',
    )?.target,
  ).toBe('["my_server","lookup_item"]');
  expect(
    approvalTarget({ kind: 'other', name: 'mcp__ambiguous__server__tool' }, '/work'),
  ).toBeUndefined();
  expect(pattern('other', { command: 'bun test' })).toBeUndefined();
  expect(pattern('', null)).toBeUndefined();
});

test('ACP attaches patterns from merged structural details, and never forwards allow_always', async () => {
  const s = scriptedAgent();
  await s.backend.startAgent(launch);
  s.backend.submit(submission);
  s.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'call',
    kind: 'execute',
    rawInput: { command: 'bun test a' },
    title: 'Run tests',
  });
  const options = [
    { optionId: 'once', name: 'Once', kind: 'allow_once' },
    { optionId: 'always', name: 'Always', kind: 'allow_always' },
  ];
  s.request('session/request_permission', { toolCall: { toolCallId: 'call' }, options });
  const input = s.events.at(-1)!.request!;
  expect(input.approval).toEqual({ action: 'execute', target: 'bun test', context: '/test' });
  await s.backend.answerRequest({
    requestId: input.requestId,
    outcome: 'answered',
    optionId: 'always',
  });
  expect(s.channels[0]!.sent.at(-1)).toMatchObject({
    result: { outcome: { outcome: 'selected', optionId: 'once' } },
  });
  s.request('session/request_permission', {
    toolCall: { title: 'No single-use option' },
    options: [options[1]!],
  });
  const second = s.events.at(-1)!.request!;
  expect(second.approval).toBeUndefined();
  expect(
    s.backend.answerRequest({
      requestId: second.requestId,
      outcome: 'answered',
      optionId: 'always',
    }),
  ).rejects.toThrow('Persistent permission is unavailable');
  await s.backend.answerRequest({ requestId: second.requestId, outcome: 'declined' });
  await s.finish();
  s.backend.close();
});
