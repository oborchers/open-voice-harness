import { agentLaunchEnvironment } from '@ovh/live';
import { expect, test } from 'bun:test';
import { sourceServers } from '../../packages/server/src/platform/agent-sources';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';
import { parseId } from '@ovh/core/contracts';
import { resolve } from 'node:path';
import { flush, launch, scriptedAgent, submission } from '../unit/agent-helper';

test('selected MCP declarations keep named environment credentials inside the consuming runtime', () => {
  process.env['OVH_SOURCE_TEST'] = 'synthetic-test-value';
  try {
    expect(
      sourceServers([
        {
          name: 'stdio',
          config: { transport: 'stdio', command: 'tool', env_vars: ['OVH_SOURCE_TEST'] },
        },
        {
          name: 'http',
          config: {
            transport: 'http',
            url: 'http://localhost',
            bearer_token_env_var: 'OVH_SOURCE_TEST',
          },
        },
      ]),
    ).toEqual([
      {
        name: 'stdio',
        command: 'tool',
        args: [],
        env: [{ name: 'OVH_SOURCE_TEST', value: 'synthetic-test-value' }],
      },
      {
        type: 'http',
        name: 'http',
        url: 'http://localhost',
        headers: [{ name: 'Authorization', value: 'Bearer synthetic-test-value' }],
      },
    ]);
    expect(
      sourceServers([
        { name: 'stdio', config: { transport: 'stdio', command: 'tool', args: ['--test'] } },
        { name: 'http', config: { transport: 'http', url: 'http://localhost' } },
      ]),
    ).toMatchObject([{ env: [] }, { headers: [] }]);
  } finally {
    delete process.env['OVH_SOURCE_TEST'];
  }
  for (const config of [
    { transport: 'stdio', command: 'tool', env_vars: ['OVH_NO_SUCH_SOURCE_VAR'] },
    { transport: 'http', url: 'http://localhost', bearer_token_env_var: 'OVH_NO_SUCH_SOURCE_VAR' },
    { transport: 'stdio' },
    { transport: 'http' },
    { transport: 'missing' },
    { transport: 'stdio', command: 'tool', enabled_tools: ['a'] },
    { transport: 'stdio', command: 'tool', disabled_tools: ['a'] },
  ])
    expect(() => sourceServers([{ name: 'test', config }])).toThrow();
});
test('a server with a sign-in that OVH keeps never reaches session/new', async () => {
  process.env['OVH_SOURCE_TEST'] = 'synthetic-test-value';
  try {
    const mcpServers = sourceServers([
      { name: 'signed', config: { transport: 'http', url: 'http://localhost/a', oauth: true } },
      { name: 'open', config: { transport: 'http', url: 'http://localhost/b' } },
      {
        name: 'token',
        config: {
          transport: 'http',
          url: 'http://localhost/c',
          bearer_token_env_var: 'OVH_SOURCE_TEST',
        },
      },
      { name: 'local', config: { transport: 'stdio', command: 'tool' } },
    ]);
    const peer = scriptedAgent();
    await peer.backend.startAgent({ ...launch, mcpServers });
    peer.backend.submit(submission);
    await flush();
    const created = peer.channels
      .flatMap((channel) => channel.sent)
      .find((value) => value['method'] === 'session/new');
    expect(created?.['params']).toMatchObject({
      mcpServers: [{ name: 'open' }, { name: 'token' }, { name: 'local' }],
    });
  } finally {
    delete process.env['OVH_SOURCE_TEST'];
  }
});
test('resolved rule text and selected skill path become process-local Codex launch configuration', async () => {
  const processes = new AgentProcesses(agentLaunchEnvironment);
  let finish: (line: string) => void = () => {};
  const line = new Promise<string>((resolveLine) => {
    finish = resolveLine;
  });
  const channel = await processes.open(
    {
      agentId: parseId('agt', 'agt_' + '8'.repeat(26)),
      cwd: process.cwd(),
      command: process.execPath,
      args: ['-e', 'console.log(process.env.CODEX_CONFIG)'],
      rules: [],
      translate_sources: true,
      ruleText: 'resolved text',
      skills: [resolve('tests/fixtures')],
      mcpServers: [],
    },
    { line: finish, lost: () => {} },
  );
  expect(JSON.parse(await line)).toMatchObject({
    developer_instructions: 'resolved text',
    skills: { config: [{ path: resolve('tests/fixtures'), enabled: true }] },
  });
  channel.close();
  processes.close();
});

test('launcher reads selected rules via the platform when resolved text is absent', () => {
  const reads: string[] = [];
  const env = agentLaunchEnvironment(
    {
      agentId: parseId('agt', 'agt_' + '8'.repeat(26)),
      cwd: '.',
      command: 'fixture',
      args: [],
      rules: ['global.md', 'project.md'],
      skills: [],
      mcpServers: [],
      translate_sources: true,
    },
    {},
    {},
    {
      readRule(path) {
        reads.push(path);
        return 'Rule from ' + path;
      },
      skillPath: (path) => path,
    },
  );
  expect(reads).toEqual(['global.md', 'project.md']);
  expect(JSON.parse(env['CODEX_CONFIG']!)).toMatchObject({
    developer_instructions: 'Rule from global.md\n\nRule from project.md',
  });
});

test('owned agent children inherit login paths but never unrelated server secrets', async () => {
  const processes = new AgentProcesses(agentLaunchEnvironment);
  let finish: (line: string) => void = () => {};
  const line = new Promise<string>((resolveLine) => {
    finish = resolveLine;
  });
  const previous = process.env['CODEX_HOME'];
  const previousClaude = process.env['CLAUDE_CONFIG_DIR'];
  process.env['CODEX_HOME'] = '/tmp/disposable-native-home';
  process.env['CLAUDE_CONFIG_DIR'] = '/tmp/disposable-claude-home';
  process.env['OVH_UNRELATED_SERVER_SECRET'] = 'synthetic-server-value';
  try {
    const child = await processes.open(
      {
        agentId: parseId('agt', 'agt_' + '8'.repeat(26)),
        cwd: process.cwd(),
        command: process.execPath,
        args: [
          '-e',
          'console.log(JSON.stringify({secretPresent:Object.hasOwn(process.env,"OVH_UNRELATED_SERVER_SECRET"),loginHome:process.env.CODEX_HOME,claudeHome:process.env.CLAUDE_CONFIG_DIR,homePresent:!!process.env.HOME}))',
        ],
        rules: [],
        skills: [],
        mcpServers: [],
      },
      { line: finish, lost: () => {} },
    );
    expect(JSON.parse(await line)).toEqual({
      secretPresent: false,
      loginHome: '/tmp/disposable-native-home',
      claudeHome: '/tmp/disposable-claude-home',
      homePresent: true,
    });
    child.close();
  } finally {
    processes.close();
    delete process.env['OVH_UNRELATED_SERVER_SECRET'];
    if (previous === undefined) delete process.env['CODEX_HOME'];
    else process.env['CODEX_HOME'] = previous;
    if (previousClaude === undefined) delete process.env['CLAUDE_CONFIG_DIR'];
    else process.env['CLAUDE_CONFIG_DIR'] = previousClaude;
  }
});

test('direct Codex launches default to native discovery even with selected or missing OVH source paths', async () => {
  const processes = new AgentProcesses(agentLaunchEnvironment);
  let finish: (line: string) => void = () => {};
  const line = new Promise<string>((done) => {
    finish = done;
  });
  try {
    const child = await processes.open(
      {
        agentId: parseId('agt', 'agt_' + '8'.repeat(26)),
        cwd: process.cwd(),
        command: process.execPath,
        args: ['-e', 'console.log(JSON.stringify({config:process.env.CODEX_CONFIG??null}))'],
        rules: ['missing-native-rule.md'],
        skills: ['missing-native-skill/SKILL.md'],
        ruleText: 'Do not inject this',
        mcpServers: [],
      },
      { line: finish, lost: () => {} },
    );
    expect(JSON.parse(await line)).toEqual({ config: null });
    child.close();
  } finally {
    processes.close();
  }
});
