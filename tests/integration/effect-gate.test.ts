import { afterEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import { cleanup, httpPeer, launch, put, workspace } from './mcp-helpers';

afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});

test('direct MCP agent invocation uses the gate without a provider journal and retains its background epoch', async () => {
  const opts = workspace();
  const peer = httpPeer({
    onCall: () => {
      app.store.connect(sessionId, 'provider');
      app.tools.cancel();
    },
  });
  put(
    join(opts.home, 'mcp.toml'),
    `config_version=1\n[servers.remote]\ntransport="http"\nurl="${peer.url}"`,
  );
  const app = launch(opts);
  const sessionId = app.store.snapshot(app.store.resume(opts.cwd).id).session.id;
  await app.mcp.discover('remote');
  expect(app.store.calls(sessionId)).toEqual([]);
  expect(await app.mcp.invoke('remote__echo', { text: 'background effect' })).toMatchObject({
    label: 'http',
    input: { text: 'background effect' },
  });
  expect(peer.counts.call).toBe(1);
  expect(app.store.calls(sessionId)).toEqual([]);
  expect(app.store.events(0).some((event) => event.type === 'tool.succeeded')).toBe(true);
});

test('gate sequence assertion rejects skipping the running journal transition', async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      'test',
      '--preload',
      './tests/fixtures/recovery-mutants.ts',
      '--test-name-pattern',
      'core effect gate preserves prepare',
      'tests/unit/effect-gate.test.ts',
    ],
    {
      env: { ...process.env, OVH_RECOVERY_MUTATION: 'gate-running' },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = stdout + stderr;
  expect(status).toBe(1);
  expect(output).toContain('error: expect(received)');
  expect(output).toContain('(fail) core effect gate preserves prepare');
  expect(output).toContain('0 pass');
  expect(output).toContain('1 fail');
  expect(output).not.toContain('Recovery mutation anchor missing');
  expect(output).not.toContain('timed out');
});
