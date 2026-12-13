import { rejects } from '../rejections';
import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ToolProcesses,
  preTool,
  commandEnvironment,
} from '../../packages/server/src/platform/tool-process';
import {
  ToolFiles,
  filePath,
  argumentsObject,
  stringArgument,
} from '../../packages/server/src/platform/tool-files';
import { ToolRuntime } from '../../packages/server/src/platform/tool-runtime';
import { fetchPage, publicAddress } from '../../packages/server/src/platform/tool-web';
import type { WebNetwork } from '../../packages/server/src/platform/tool-web';
import type { JsonValue, RuntimeConfig } from '@ovh/core/contracts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-tools-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'work'));
  return { root, cwd: join(root, 'work') };
}
const profile: RuntimeConfig['profile'] = { live: { adapter: 'fake' }, budget: 4000, strings: {} };
function asObject(value: JsonValue) {
  return value as { [key: string]: JsonValue };
}

test('file effects stay in the temporary working folder, support explicit outside paths and atomic unique edits', () => {
  const { root, cwd } = workspace();
  const files = new ToolFiles(cwd, 16);
  expect(files.file('write', { path: 'example.txt', text: 'one two three' })).toMatchObject({
    written: true,
  });
  expect(files.file('read', { path: 'example.txt', offset: 4, limit: 3 })).toMatchObject({
    text: 'two',
    nextOffset: 7,
    truncated: true,
  });
  expect(files.file('read', { path: 'example.txt' })).toMatchObject({
    text: 'one two three',
    truncated: false,
  });
  expect(files.file('read', { path: 'example.txt', offset: 0, limit: 999 })).toMatchObject({
    text: 'one two three',
  });
  files.file('edit', { path: 'example.txt', old: 'two', replacement: '$&literal' });
  expect(readFileSync(join(cwd, 'example.txt'), 'utf8')).toBe('one $&literal three');
  expect(files.file('read', { path: 'example.txt' })).toMatchObject({ truncated: true });
  expect(() => files.file('edit', { path: 'example.txt', old: '', replacement: 'x' })).toThrow(
    'exact',
  );
  expect(() =>
    files.file('edit', { path: 'example.txt', old: 'absent', replacement: 'x' }),
  ).toThrow('exact');
  writeFileSync(join(root, 'outside'), 'allowed');
  expect(files.file('read', { path: '../outside' })).toMatchObject({ text: 'allowed' });
  expect(statSync(join(cwd, 'example.txt')).mode & 0o777).toBe(0o600);
  const restricted = new ToolFiles(cwd, 16, '.');
  expect(() => restricted.file('read', { path: '../outside' })).toThrow('file root');
  symlinkSync(root, join(cwd, 'escape'));
  expect(() => restricted.file('write', { path: 'escape/new', text: 'blocked' })).toThrow(
    'file root',
  );
  expect(filePath('new/folder/file', cwd, '.')).toBe(join(cwd, 'new/folder/file'));
  files.file('write', { path: 'nested/created', text: 'yes' });
  expect(() => files.file('read', { path: 'example.txt', offset: -1, limit: 2 })).toThrow(
    'read range',
  );
  expect(() => files.file('read', { path: 'example.txt', offset: 0, limit: 0 })).toThrow(
    'read range',
  );
  expect(() => files.file('read', { path: 'example.txt', offset: 0.1, limit: 2 })).toThrow(
    'read range',
  );
  expect(() => files.file('read', { path: 'example.txt', offset: 0, limit: 1.5 })).toThrow(
    'read range',
  );
  expect(() => files.file('read', { path: 'absent' })).toThrow();
  writeFileSync(join(cwd, 'large'), Buffer.alloc(1048577));
  expect(() => files.file('edit', { path: 'large', old: 'x', replacement: 'y' })).toThrow(
    'one MiB',
  );
  expect(() => files.file('write', { path: 'nested', text: 'cannot replace directory' })).toThrow();
  expect(() => argumentsObject([])).toThrow('Expected object');
  expect(() => argumentsObject(null)).toThrow('Expected object');
  expect(() => argumentsObject('text')).toThrow('Expected object');
  expect(() => stringArgument({}, 'missing')).toThrow('Expected string');
});
test('glob and grep cap search work, skip binary files and report truncation', () => {
  const { cwd } = workspace();
  const files = new ToolFiles(cwd, 1024);
  writeFileSync(join(cwd, 'text.txt'), 'first\nneedle\nlast');
  writeFileSync(join(cwd, 'binary.txt'), Buffer.from([0, 110, 101, 101, 100, 108, 101]));
  expect(files.search('grep', { pattern: 'needle', glob: '*.txt' })).toEqual({
    results: [{ path: 'text.txt', line: 2, text: 'needle' }],
    truncated: false,
  });
  expect(asObject(files.search('glob', { pattern: '*.txt' }))['results']).toHaveLength(2);
  writeFileSync(join(cwd, 'large-source.ts'), 'x'.repeat(90000) + '\nneedle\n');
  expect(files.search('grep', { pattern: 'needle', glob: 'large-source.ts' })).toEqual({
    results: [{ path: 'large-source.ts', line: 2, text: 'needle' }],
    truncated: false,
  });
  writeFileSync(join(cwd, 'capped-source.ts'), 'needle\n' + 'x'.repeat(1048576));
  expect(files.search('grep', { pattern: 'needle', glob: 'capped-source.ts' })).toMatchObject({
    results: [{ path: 'capped-source.ts', line: 1, text: 'needle' }],
    truncated: true,
  });
  writeFileSync(join(cwd, 'big.txt'), 'x'.repeat(2048));
  expect(files.search('grep', { pattern: 'x', glob: 'big.txt' })).toEqual({
    results: [],
    truncated: true,
  });
  for (let index = 0; index < 105; index++) writeFileSync(join(cwd, `match-${index}`), 'needle');
  expect(asObject(files.search('glob', { pattern: 'match-*' }))['truncated']).toBe(true);
  const countLimited = asObject(new ToolFiles(cwd, 65536).search('glob', { pattern: 'match-*' }));
  expect(countLimited['results']).toHaveLength(100);
  expect(countLimited['truncated']).toBe(true);
  expect(asObject(new ToolFiles(cwd, 1).search('glob', { pattern: '*' }))['truncated']).toBe(true);
  writeFileSync(join(cwd, 'many-lines'), 'hit\n'.repeat(150));
  expect(files.search('grep', { pattern: 'hit', glob: 'many-lines' })).toMatchObject({
    truncated: true,
  });
  expect(() => files.search('grep', { pattern: '[', glob: '*' })).toThrow();
});
test('shell uses cwd, bounds both output streams and excludes server secrets', async () => {
  const { cwd } = workspace();
  process.env['OVH_TEST_SERVER_SECRET'] = 'nonfunctional-test-value';
  const saved = process.env['LC_ALL'];
  delete process.env['LC_ALL'];
  cleanup.push(() => {
    delete process.env['OVH_TEST_SERVER_SECRET'];
    if (saved !== undefined) process.env['LC_ALL'] = saved;
  });
  expect(commandEnvironment()['OVH_TEST_SERVER_SECRET']).toBeUndefined();
  const processes = new ToolProcesses(cwd, 8);
  const result = await processes.run(
    [
      'bash',
      '--noprofile',
      '--norc',
      '-c',
      'printf 1234567890; printf 0987654321 >&2; test -z "$OVH_TEST_SERVER_SECRET"',
    ],
    '',
    1000,
  );
  expect(result).toMatchObject({
    exitCode: 0,
    stdout: '12345678',
    stderr: '09876543',
    truncated: true,
    timedOut: false,
  });
  const drain = new ToolProcesses(cwd, 65536);
  const finalOutput = await drain.run(['bash', '-c', 'printf %65536s x'], '', 1000);
  expect(finalOutput.stdout.length).toBe(65536);
  const unicode = await processes.run(
    [
      process.execPath,
      '-e',
      'process.stdout.write(Buffer.from([0xc3]));process.stderr.write(Buffer.from([0xc3]));setTimeout(()=>{process.stdout.write(Buffer.from([0xa4]));process.stderr.write(Buffer.from([0x9f]));},20)',
    ],
    '',
    1000,
  );
  expect(unicode).toMatchObject({ stdout: 'ä', stderr: 'ß', truncated: false });
  const openedAt = Date.now();
  const detached = await processes.run(['bash', '-c', 'sleep 2 & printf opened'], '', 1000);
  expect(detached.stdout).toBe('opened');
  expect(Date.now() - openedAt).toBeLessThan(1000);
  await rejects(processes.run(['ovh_nonexistent_test_executable'], '', 1000), 'could not start');
  const runtime = new ToolRuntime(cwd, {
    ...profile,
    tools: { output_bytes: 4096, timeout_ms: 1000 },
  });
  expect(asObject(await runtime.execute('bash', { command: 'pwd' }))['stdout']).toContain(
    cwd.replace('/var/', '/private/var/'),
  );
  expect(await runtime.execute('write', { path: 'runtime-file', text: 'ok' })).toMatchObject({
    written: true,
  });
  expect(await runtime.execute('read', { path: 'runtime-file' })).toMatchObject({ text: 'ok' });
  expect(await runtime.execute('glob', { pattern: 'runtime-*' })).toMatchObject({
    results: ['runtime-file'],
  });
  expect(await runtime.execute('grep', { glob: 'runtime-*', pattern: 'ok' })).toMatchObject({
    truncated: false,
  });
  await rejects(runtime.execute('absent', {}), 'Unknown built-in');
  runtime.stop();
});
function processTerminated(pid: number): boolean {
  try {
    if (process.platform === 'linux') {
      // Linux keeps a killed orphan visible until its new parent reaps it.
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z');
    }
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ESRCH', 'ENOENT'].includes(String(error.code))
    )
      return true;
    throw error;
  }
}

async function waitForProcessCondition(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 1000;
  while (!condition() && performance.now() < deadline) await Bun.sleep(5);
  expect(condition()).toBe(true);
}

test('timeout and stop terminate process groups including stubborn grandchildren', async () => {
  const { cwd } = workspace();
  const processes = new ToolProcesses(cwd, 4096);
  const timed = await processes.run(
    ['bash', '-c', 'trap "" TERM; sleep 30 & child=$!; echo "$child" > grandchild.pid; wait'],
    '',
    200,
  );
  expect(timed.timedOut).toBe(true);
  const pid = Number(readFileSync(join(cwd, 'grandchild.pid'), 'utf8'));
  await waitForProcessCondition(() => processTerminated(pid));

  const stoppedPid = join(cwd, 'stopped-grandchild.pid');
  const kill = spyOn(process, 'kill');
  try {
    const running = processes.run(
      [
        'bash',
        '-c',
        [
          'echo "$$" > group.pid',
          'trap "" TERM',
          'sleep 30 </dev/null >/dev/null 2>&1 & child=$!',
          'trap - TERM',
          'echo "$child" > stopped-grandchild.pid',
          'wait',
        ].join('\n'),
      ],
      '',
      5000,
    );
    await waitForProcessCondition(() => existsSync(stoppedPid) && statSync(stoppedPid).size > 0);
    processes.stop();
    const result = await running;
    expect(result.timedOut).toBe(false);
    expect(result.exitCode).not.toBe(0);
    const group = Number(readFileSync(join(cwd, 'group.pid'), 'utf8'));
    expect(kill).toHaveBeenCalledWith(-group, 'SIGKILL');
    const stopped = Number(readFileSync(stoppedPid, 'utf8'));
    await waitForProcessCondition(() => processTerminated(stopped));
  } finally {
    kill.mockRestore();
    processes.stop();
  }
});
test('fake app opener receives the path and working folder without opening a real app', async () => {
  const { cwd } = workspace();
  const bin = join(cwd, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'open'), '#!/bin/sh\nprintf "%s\\n" "$PWD" "$@" > "$PWD/opened.txt"\n', {
    mode: 0o700,
  });
  const oldPath = process.env['PATH'];
  process.env['PATH'] = `${bin}:${oldPath ?? ''}`;
  cleanup.push(() => {
    if (oldPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = oldPath;
  });
  const runtime = new ToolRuntime(cwd, profile);
  expect(await runtime.execute('bash', { command: 'open -a Preview example.txt' })).toMatchObject({
    exitCode: 0,
  });
  expect(readFileSync(join(cwd, 'opened.txt'), 'utf8')).toBe(
    `${realpathSync(cwd)}\n-a\nPreview\nexample.txt\n`,
  );
});
test('pre_tool preserves ordered deny semantics and fails closed for invalid output, missing command and timeout', async () => {
  const { cwd } = workspace();
  const processes = new ToolProcesses(cwd, 4096);
  const observed: JsonValue[] = [];
  const decision = await preTool(
    [
      { command: 'bash', args: ['-c', 'cat > hook-input; printf \'{"reason":"allowed"}\''] },
      { command: 'bash', args: ['-c', 'printf \'{"reason":"blocked"}\'; exit 2'] },
      { command: 'bash', args: ['-c', 'touch should-not-exist'] },
    ],
    processes,
    { toolName: 'write' },
    (_source, value) => observed.push(value),
  );
  expect(decision).toMatchObject({ allowed: false, reason: 'blocked' });
  expect(JSON.parse(readFileSync(join(cwd, 'hook-input'), 'utf8'))).toEqual({ toolName: 'write' });
  expect(observed).toHaveLength(2);
  for (const output of ['rubbish', 'null', '[]', '1', '{"reason":1}', '{"unexpected":true}']) {
    expect(
      (await preTool([{ command: 'bash', args: ['-c', `printf '%s' '${output}'`] }], processes, {}))
        .allowed,
    ).toBe(false);
  }
  expect((await preTool([{ command: 'ovh_missing_hook_executable' }], processes, {})).allowed).toBe(
    false,
  );
  expect((await preTool([{ command: 'true' }], processes, {})).allowed).toBe(true);
  expect(await preTool([], processes, {})).toMatchObject({ allowed: true });
  expect(
    (
      await preTool(
        [{ command: 'slow' }],
        {
          run: (_argv, _input, timeout) => {
            expect(timeout).toBe(10000);
            return Promise.resolve({
              exitCode: 0,
              stdout: '',
              stderr: '',
              truncated: false,
              timedOut: true,
            });
          },
        },
        {},
      )
    ).allowed,
  ).toBe(false);
});
function webFixture(responses: Response[], addresses = ['93.184.216.34']): WebNetwork {
  return {
    addresses: () => Promise.resolve(addresses),
    fetch: () => Promise.resolve(responses.shift()!),
  };
}
const webInput = () => ({
  url: 'https://example.org/page',
  bytes: 8,
  timeout: 1000,
  signal: new AbortController().signal,
});
test('web page fetching labels final URL, bounds data, validates redirects and rejects private addresses', async () => {
  for (const address of [
    '127.0.0.1',
    '10.0.0.1',
    '172.20.0.1',
    '192.168.1.1',
    '169.254.1.2',
    '100.64.0.1',
    '224.0.0.1',
    '0.0.0.0',
    '198.18.0.1',
    '::1',
    'fe80::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    'invalid',
  ])
    expect(publicAddress(address)).toBe(false);
  expect(publicAddress('93.184.216.34')).toBe(true);
  expect(publicAddress('2606:4700::1111')).toBe(true);
  expect(await fetchPage(webInput(), webFixture([new Response('abcdefghijk')]))).toMatchObject({
    url: 'https://example.org/page',
    text: 'abcdefgh',
    truncated: true,
  });
  expect(
    await fetchPage(
      webInput(),
      webFixture([
        new Response(null, { status: 302, headers: { location: '/final' } }),
        new Response('ok'),
      ]),
    ),
  ).toMatchObject({ url: 'https://example.org/final', text: 'ok', truncated: false });
  expect(await fetchPage(webInput(), webFixture([new Response(null)]))).toMatchObject({
    text: '',
    truncated: false,
  });
  await rejects(fetchPage({ ...webInput(), url: 'file:///etc/hosts' }, webFixture([])), 'HTTP(S)');
  await rejects(
    fetchPage({ ...webInput(), url: 'https://user@example.org' }, webFixture([])),
    'HTTP(S)',
  );
  await rejects(fetchPage(webInput(), webFixture([], [])), 'Private');
  await rejects(fetchPage(webInput(), webFixture([], ['127.0.0.1'])), 'Private');
  await rejects(
    fetchPage(webInput(), webFixture([new Response('no', { status: 403 })])),
    'HTTP 403',
  );
  await rejects(
    fetchPage(
      webInput(),
      webFixture(
        Array.from(
          { length: 6 },
          () => new Response(null, { status: 301, headers: { location: '/again' } }),
        ),
      ),
    ),
    'Too many',
  );
  const redirected: WebNetwork = {
    addresses: (host) =>
      Promise.resolve(host === 'example.org' ? ['93.184.216.34'] : ['127.0.0.1']),
    fetch: () =>
      Promise.resolve(
        new Response(null, { status: 307, headers: { location: 'http://127.0.0.1/private' } }),
      ),
  };
  await rejects(fetchPage(webInput(), redirected), 'Private');
  await rejects(fetchPage({ ...webInput(), signal: AbortSignal.abort() }, webFixture([])));
  await rejects(fetchPage({ ...webInput(), url: 'http://127.0.0.1' }), 'Private');
  await rejects(fetchPage({ ...webInput(), url: 'http://localhost' }), 'Private');
  const runtime = new ToolRuntime(workspace().cwd, profile);
  await rejects(runtime.execute('web_fetch', { url: 'http://127.0.0.1' }), 'Private');
  runtime.stop();
});

test('terminal listeners precede stdin delivery even when a hook exits synchronously', () => {
  for (let round = 0; round < 50; round++) {
    const child = Bun.spawnSync(
      [
        process.execPath,
        resolve('tests/fixtures/hooks/fast-exit.mjs'),
        resolve('packages/server/src/platform/tool-process.ts'),
      ],
      { env: commandEnvironment(), stdout: 'pipe', stderr: 'pipe' },
    );
    expect(child.exitCode).toBe(0);
    expect(new TextDecoder().decode(child.stderr)).not.toContain('Fast child exit was missed');
  }
});

test('short-lived denying hooks settle in 50 rounds of concurrently closing input pipes', async () => {
  const { cwd } = workspace();
  const processes = new ToolProcesses(cwd, 1024);
  cleanup.push(() => processes.stop());
  for (let round = 0; round < 50; round++) {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => processes.run(['false'], '{"fixture":true}', 1000)),
    );
    for (const result of results) expect(result).toMatchObject({ exitCode: 1, timedOut: false });
  }
});

test('hooks already terminated when spawn returns settle for exit codes and signals', () => {
  for (const mode of ['exit-before-return', 'signal-before-return']) {
    const child = Bun.spawnSync(
      [
        process.execPath,
        resolve('tests/fixtures/hooks/fast-exit.mjs'),
        resolve('packages/server/src/platform/tool-process.ts'),
        mode,
      ],
      { env: commandEnvironment(), stdout: 'pipe', stderr: 'pipe' },
    );
    expect(new TextDecoder().decode(child.stderr)).toBe('');
    expect(child.exitCode).toBe(0);
  }
});

test('large shell output is saved byte for byte while previews stay bounded', async () => {
  const { cwd } = workspace();
  const runtime = new ToolRuntime(cwd, {
    live: { adapter: 'fake' },
    strings: {},
    budget: 1,
    tools: { output_bytes: 256 },
  });
  try {
    const result = (await runtime.execute('bash', {
      command: "for i in {1..1000}; do printf 'Grüße\\n'; printf 'Fehler: ö\\n' >&2; done",
    })) as {
      stdout: string;
      stderr: string;
      truncated: boolean;
      outputFiles: { stdout: string; stderr: string };
      outputBytes: { stdout: number; stderr: number };
      outputNotice: string;
      timedOut: boolean;
    };
    expect(result.truncated).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(new TextEncoder().encode(result.stdout).byteLength).toBeLessThan(260);
    expect(readFileSync(result.outputFiles.stdout, 'utf8')).toBe('Grüße\n'.repeat(1000));
    expect(readFileSync(result.outputFiles.stderr, 'utf8')).toBe('Fehler: ö\n'.repeat(1000));
    expect(result.outputBytes).toEqual({
      stdout: Buffer.byteLength('Grüße\n'.repeat(1000)),
      stderr: Buffer.byteLength('Fehler: ö\n'.repeat(1000)),
    });
    expect(result.outputNotice).toContain('read it in ranges');
    const read = (await runtime.execute('read', {
      path: result.outputFiles.stdout,
      limit: 32,
    })) as { text: string; nextOffset: number; truncated: boolean };
    expect(read.text.startsWith('Grüße')).toBe(true);
    expect(read.truncated).toBe(true);
    const small = (await runtime.execute('bash', { command: 'printf small' })) as {
      outputFiles?: unknown;
    };
    expect(small.outputFiles).toBeUndefined();
  } finally {
    runtime.close();
  }
});
