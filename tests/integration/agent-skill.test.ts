import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationId } from '@ovh/core';
import { createToken, listTokens } from '@ovh/server';
import { main } from '../../apps/cli/index';
import { cleanup, workspace, put, launch } from './mcp-helpers';
import { rpc } from './mcp-helper';

const cli = resolve('apps/cli/index.ts');
const documents = new Bun.Glob('skills/**/*.md').scanSync('.');
const texts = [...documents].map((path) => readFileSync(path, 'utf8'));
const examples = texts.flatMap((text) =>
  [...text.matchAll(/```console\n([\s\S]*?)```/g)].flatMap((match) => match[1]!.trim().split('\n')),
);
const inline = texts.flatMap((text) =>
  [...text.matchAll(/`((?:bun run )?ovh(?: [^`\n]+)?)`/g)].map((match) => match[1]!),
);
const commands = [...new Set([...examples, ...inline])];
const documentedTools = [
  ...new Set(
    texts.flatMap((text) =>
      [...text.matchAll(/`((?:messages\/|agent_|http_)[a-z_]+|notify|ask)`/g)].map(
        (match) => match[1]!,
      ),
    ),
  ),
];

afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

function run(args: string[], opts: { home: string; cwd: string }) {
  return Bun.spawnSync([process.execPath, cli, ...args], { cwd: opts.cwd });
}

// Execute documentation, rather than maintaining a second command inventory.
// Tokens stay in captured stdout and are never included in assertion diagnostics.
test('every skill CLI command and option is supported by the executable', async () => {
  const opts = workspace('[server]\nport=0');
  put(
    join(opts.home, 'profiles/offline/profile.toml'),
    'config_version=1\n[profile.live]\nadapter="fake"',
  );
  const app = launch(opts);
  const sessionId = app.store.events(0)[0]!.sessionId;
  app.close();
  createToken(opts, 'docs-fixture');
  const substitutions: Record<string, string> = {
    '<home>': opts.home,
    '<session-id>': sessionId,
    '<conversation-id>': conversationId(sessionId),
    '<principal>': 'token:' + listTokens(opts).find(({ sender }) => sender === 'docs-fixture')!.id,
  };
  expect(commands.length).toBeGreaterThan(4);
  const help = run(['--help'], opts).stdout.toString();
  for (const command of commands) {
    const args = command
      .replace(/^bun run /, '')
      .split(/\s+/)
      .slice(1)
      .map((arg) => substitutions[arg] ?? arg);
    for (const option of args.filter((arg) => arg.startsWith('--')))
      expect(help.includes(option)).toBe(true);
    if (!args.includes('--home')) args.push('--home', opts.home);
    if (args[0]?.startsWith('--') && args[0] !== '--help') {
      const process = Bun.spawn([Bun.which('bun')!, cli, ...args], {
        cwd: opts.cwd,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      try {
        const reader = process.stdout.getReader();
        const first = await reader.read();
        if (first.done) throw new Error(await new Response(process.stderr).text());
        const url = new TextDecoder().decode(first.value).trim();
        expect(new URL(url).hostname).toBe('127.0.0.1');
        expect((await fetch(new URL('/v1/session', url))).status).toBe(200);
        await reader.cancel();
      } finally {
        process.kill();
        await process.exited;
      }
    } else {
      const result = run(args, opts);
      expect(result.exitCode, command).toBe(0);
    }
  }
}, 20000);

test('message access rejects an incomplete grant or unknown mode before opening state', () => {
  const { home } = workspace();
  for (const args of [
    ['grant', 'token:fixture'],
    ['mode', 'unknown'],
  ]) {
    expect(() => main(['message-access', ...args, '--home', home])).toThrow(
      'Usage: ovh message-access',
    );
  }
  expect(existsSync(join(home, 'state', 'runtime.sqlite'))).toBe(false);
});

test('checkout commands read a report without ovh on PATH', () => {
  const opts = workspace();
  const bin = join(opts.root, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'bun'));
  const env = { ...process.env, PATH: bin };
  expect(Bun.which('ovh', { PATH: bin })).toBeNull();
  const checkout = resolve('.');
  launch({ ...opts, cwd: checkout }).close();
  const fallback = commands.filter((command) => command.startsWith('bun run ovh '));
  expect(fallback).toContain('bun run ovh --help');
  expect(fallback).toContain('bun run ovh report --home <home> --json');
  for (const command of fallback) {
    const args = command
      .split(/\s+/)
      .slice(1)
      .map((arg) => (arg === '<home>' ? opts.home : arg));
    const result = Bun.spawnSync([process.execPath, ...args], { cwd: checkout, env });
    expect(result.exitCode).toBe(0);
    if (args.includes('report')) {
      const report = JSON.parse(result.stdout.toString()) as { status: string };
      expect(report.status).toBe('PASS');
    }
  }
  // The absolute entry path preserves a different project's latest-session selection.
  launch(opts).close();
  const result = Bun.spawnSync([process.execPath, cli, 'report', '--home', opts.home, '--json'], {
    cwd: opts.cwd,
    env,
  });
  expect(result.exitCode).toBe(0);
  const report = JSON.parse(result.stdout.toString()) as { status: string };
  expect(report.status).toBe('PASS');
});

test('skill MCP tools match discovery, send an offline notice, ask and read a JSON report', async () => {
  const opts = workspace('[auth]\nmode="token"\n[profile.live]\nadapter="fake"');
  put(
    join(opts.home, 'tools/reference.json'),
    JSON.stringify({
      name: 'read_reference',
      description: 'Offline discovery fixture.',
      method: 'GET',
      url: 'https://example.com/records/{id}',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    }),
  );
  const issued = run(['token', 'create', 'coding-agent', '--home', opts.home], opts);
  expect(issued.exitCode).toBe(0);
  // Model the consuming client boundary: credential enters only its environment.
  const clientEnvironment = { OVH_SENDER_TOKEN: issued.stdout.toString().trim() };
  const headers = { Authorization: `Bearer ${clientEnvironment.OVH_SENDER_TOKEN}` };
  const app = launch(opts);
  const principal = 'token:' + listTokens(opts).find(({ sender }) => sender === 'coding-agent')!.id;
  const destination = conversationId(app.messages.ports.sessionId);
  expect(
    run(['message-access', 'grant', principal, destination, '--home', opts.home], opts).exitCode,
  ).toBe(0);
  expect((await rpc(app.url, 'server/discover', {}, false, headers)).result).toMatchObject({
    supportedVersions: ['2026-07-28'],
  });
  const catalog = (await rpc(app.url, 'tools/list', {}, false, headers)).result['tools'] as {
    name: string;
  }[];
  expect(documentedTools).toContain('messages/get');
  expect(documentedTools).toContain('messages/cancel');
  expect(documentedTools).toContain('agent_status');
  expect(documentedTools).toContain('http_result');
  for (const name of documentedTools.filter((tool) => !tool.startsWith('http_')))
    expect(catalog.map((tool) => tool.name)).toContain(name);
  expect(catalog.map((tool) => tool.name)).not.toContain('http_result');
  expect(catalog.map((tool) => tool.name)).not.toContain('read_reference');
  const payloads = texts.flatMap((text) =>
    [...text.matchAll(/```json\n([\s\S]*?)```/g)].map(
      (match) => JSON.parse(match[1]!) as Record<string, unknown>,
    ),
  );
  expect(payloads).toHaveLength(2);
  for (const payload of payloads) {
    expect(catalog.some((tool) => tool.name === payload['name'])).toBe(true);
    const response = await rpc(app.url, 'tools/call', payload, false, headers);
    expect(response.error).toBeUndefined();
    const view = response.result['structuredContent'] as { message: { id: string; state: string } };
    expect(view.message.state).toBe('queued');
    const polled = await rpc(
      app.url,
      'tools/call',
      { name: 'messages/get', arguments: { message_id: view.message.id } },
      false,
      headers,
    );
    expect(polled.result).toMatchObject({
      structuredContent: { message: { id: view.message.id }, details: { sender: 'coding-agent' } },
    });
  }
  app.close();
  const result = run(['report', '--home', opts.home, '--json'], opts);
  expect(result.exitCode).toBe(0);
  const report = JSON.parse(result.stdout.toString()) as {
    status: string;
    timeline: { type: string }[];
    evidence: { mediaOutput: boolean };
  };
  expect(report.status).toBe('PASS');
  expect(report.timeline.some((event) => event.type === 'record.changed')).toBe(true);
  expect(report.evidence.mediaOutput).toBe(false);
});
