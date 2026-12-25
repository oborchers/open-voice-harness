import { afterEach, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { conversationId, taskText } from '@ovh/core';
import type { AttachmentId, ConversationAttachment, JsonValue } from '@ovh/core/contracts';
import { qualifiedMcpName } from '@ovh/tools';
import { createHash } from 'node:crypto';
import { cleanup, workspace, put, launch, httpPeer, outcome, loaded } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

for (const server of ['sessions', 'sessions__extended_' + 's'.repeat(60)]) {
  test(`external agents discover and call the real MCP client for ${server}`, async () => {
    const name = (tool: string) =>
      qualifiedMcpName(server, tool, {
        hash: (text) => createHash('sha256').update(text).digest('hex'),
      });
    const withFile = server === 'sessions';
    const calls: (JsonValue | undefined)[] = [];
    const peer = httpPeer({
      mode: 'agent',
      agentAttachments: withFile,
      onCall: (args) => calls.push(args),
    });
    const opts = workspace(
      `[profile.agents.existing]\nbackend="external-mcp"\nsessionRef="fixture-session"\n[profile.agents.existing.operations]\nsubmit="${name('submit')}"\nstatus="${name('status')}"\nresult="${name('result')}"`,
    );
    put(
      join(opts.home, 'mcp.toml'),
      `config_version=1\n[servers.${server}]\ntransport="http"\nurl="${peer.url}"`,
    );
    const app = launch(opts);
    expect(peer.counts.initialize).toBe(0);
    await app.agents.start('existing');
    const sent = new Promise<void>((resolve) => {
      const off = app.store.subscribe((event) => {
        if (
          event.type === 'record.changed' &&
          (event.data as { id?: string; state?: string }).id?.startsWith('task_') &&
          (event.data as { state?: string }).state === 'accepted'
        ) {
          off();
          resolve();
        }
      });
    });
    const attachments: AttachmentId[] = [];
    const bytes = 'AAECAw==';
    if (withFile) {
      const session = app.store.events(0)[0]!.sessionId;
      const response = await fetch(
        new URL(`/v1/conversations/${conversationId(session)}/attachments`, app.url),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'fixture-file' },
          body: JSON.stringify({
            name: 'data.bin',
            mediaType: 'application/octet-stream',
            data: bytes,
          }),
        },
      );
      expect(response.status).toBe(200);
      attachments.push(((await response.json()) as ConversationAttachment).id);
    }
    const accepted = app.agents.submit(
      'existing',
      taskText('Run fixture task'),
      'external-once',
      attachments,
    );
    await sent;
    // Once when the conversation is prepared, once when the agent discovers the server.
    expect(peer.counts.list).toBe(2);
    if (withFile)
      expect(calls[0]).toMatchObject({
        attachments: [{ data: bytes, attachment: { id: attachments[0] } }],
      });
    const status = await app.agents.status(accepted.taskId);
    expect(status.state).toBe('completed');
    expect((await app.agents.fetchResult(accepted.taskId)).output).toBe('MCP agent completed');
    expect(peer.counts.list).toBe(2);
    expect(peer.counts.call).toBe(3);
    const envelopes = app.store.events(0).filter((event) => event.type === 'external.input');
    expect(JSON.stringify(envelopes)).toContain(`mcp:${server}/submit`);
  });
}

test('owned ACP agent receives selected MCP declarations and uses the same server as voice tools', async () => {
  const peer = httpPeer();
  const opts = workspace(
    `[profile]\nmcp_servers=["selected"]\n[profile.agents.owned]\nbackend="acp"\nharness="codex"\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify([resolve('tests/fixtures/mcp/acp.mjs'), 'REPLACE_MARKER'])}`,
  );
  const marker = join(opts.root, 'sources.json');
  const configPath = join(opts.home, 'config.toml');
  put(configPath, readFileSync(configPath, 'utf8').replace('REPLACE_MARKER', marker));
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.selected]\ntransport="http"\nurl="${peer.url}"\n[servers.excluded]\ntransport="http"\nurl="http://127.0.0.1:1/mcp"`,
  );
  const app = launch(opts);
  const original = JSON.stringify(app.sources.mcpServers);
  await app.agents.start('owned');
  const finished = new Promise<void>((resolve) => {
    const off = app.attention.subscribe(() => {
      off();
      resolve();
    });
  });
  const accepted = app.agents.submit('owned', taskText('Use MCP'), 'owned-once');
  await finished;
  expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual([
    { type: 'http', name: 'selected', url: peer.url, headers: [] },
  ]);
  const result = app.agents.result(accepted.taskId);
  expect(result.state).toBe('completed');
  expect(result.output).toContain('owned agent tool call');
  expect(JSON.stringify(app.sources.mcpServers)).toBe(original);
  const discovered = await app.tools.invoke('mcp_discover', { server: 'selected', query: '' });
  expect(outcome(discovered).status).toBe('succeeded');
  const voice = await app.tools.invoke('mcp_call', {
    name: 'selected__echo',
    arguments: '{"text":"voice tool call"}',
  });
  expect(voice.text).toContain('voice tool call');
  expect(peer.counts.call).toBe(2);
});

test('McpCall works with only discover/call enabled and still honors the qualified pre_tool boundary', async () => {
  const peer = httpPeer();
  const opts = workspace('[profile.tools]\nenabled=["mcp_discover","mcp_call"]');
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  await loaded(app, 'remote');
  // The permission for mcp_call covers the direct tool. The unfit one stays behind mcp_call.
  expect(app.tools.definitions().map((tool) => tool.name)).toEqual([
    'mcp_discover',
    'mcp_call',
    'remote__echo',
  ]);
  expect(await app.mcp.invoke('remote__echo', { text: 'agent port' })).toMatchObject({
    label: 'http',
    input: { text: 'agent port' },
  });
  expect(
    JSON.stringify(app.store.events(0).filter((event) => event.type === 'external.input')),
  ).toContain('mcp:remote/echo');
});
