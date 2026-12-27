/** Optional single paid run. The caller supplies a disposable repository and pinned adapter. */
import { mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, join, relative, isAbsolute, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { start } from '@ovh/server';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue } from '@ovh/core/contracts';
import { book } from './tool-choice/ledger';

const root = resolve(process.argv[2] ?? '');
const adapter = process.argv[3];
const nativeHome = process.env['CODEX_HOME'];
if (!process.argv[2] || !adapter)
  throw new Error('Usage: bun run test:agent-live <disposable-repository> <codex-acp-executable>');
if (!nativeHome)
  throw new Error(
    'CODEX_HOME must point to an authenticated disposable directory inside the probe repository',
  );
const nativeRelative = relative(realpathSync(root), realpathSync(nativeHome));
if (nativeRelative === '..' || nativeRelative.startsWith('..' + sep) || isAbsolute(nativeRelative))
  throw new Error('CODEX_HOME must stay inside the disposable probe repository');
const home = join(root, 'probe-home'),
  skill = join(root, '.agents/skills/ovh-probe'),
  evidence = join(root, 'mcp-evidence.jsonl');
if (existsSync(join(home, 'config.toml')))
  throw new Error('Probe already ran here; no automatic paid retry');
// The agent reports no cost and has no cap, so this estimate stays booked.
book('agent', 'coding agent', 1);
mkdirSync(home, { recursive: true });
mkdirSync(skill, { recursive: true });
if (spawnSync('git', ['init', root]).status !== 0) throw new Error('Disposable Git init failed');
writeFileSync(
  join(root, 'selected-rules.md'),
  'For this acceptance run, final output must include RULE_SEEN_X7. Do not edit any files.',
);
writeFileSync(
  join(skill, 'SKILL.md'),
  '---\nname: ovh-probe\ndescription: Verify the selected OVH acceptance skill.\n---\nInclude SKILL_USED_V4 in your answer. Call acceptance MCP echo with text "skill verification". Run bun test.\n',
);
writeFileSync(
  join(root, 'probe.test.ts'),
  "import {test,expect} from 'bun:test';test('acceptance',()=>expect(2+2).toBe(4));\n",
);
const mcpScript = resolve('tests/fixtures/agent-probe-mcp.ts');
writeFileSync(
  join(home, 'config.toml'),
  `config_version=1\n[profile.agents.worker]\nbackend="acp"\nharness="codex"\ncommand=${JSON.stringify(resolve(adapter))}\nargs=[]\ncwd=${JSON.stringify(root)}\nrules=["selected-rules.md"]\nskills=[${JSON.stringify(join(skill, 'SKILL.md'))}]\noperationTimeoutMs=120000\n[[profile.agents.worker.mcpServers]]\nname="acceptance"\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(mcpScript)}]\n[[profile.agents.worker.mcpServers.env]]\nname="PROBE_EVIDENCE"\nvalue=${JSON.stringify(evidence)}\n`,
);
const handlers = new Map<string, (input: JsonValue) => Promise<JsonValue>>();
const runtime = start(
  { cwd: root, home, port: 0 },
  {
    agents: {
      registry: {
        register: (definition, handler) => {
          handlers.set(definition.name, handler);
        },
      },
    },
  },
);
const processIds: number[] = [];
let done: (value: unknown) => void = () => {},
  fail: (error: Error) => void = () => {};
const completion = new Promise<unknown>((resolveDone, reject) => {
  done = resolveDone;
  fail = reject;
});
const timeout = setTimeout(() => fail(new Error('Single real-agent probe timed out')), 150_000);
const unsubscribe = runtime.store.subscribe((event) => {
  if (event.type === 'agent.process.started') processIds.push((event.data as { pid: number }).pid);
  if (event.type !== 'record.changed') return;
  const record = event.data as { id?: string; state?: string; data?: JsonValue };
  if (
    record.id?.startsWith('task_') &&
    ['completed', 'failed', 'unknown', 'cancelled'].includes(record.state ?? '')
  )
    done(record);
});
const stopAttention = runtime.attention.subscribe(() => {
  for (const input of runtime.inputs.list()) {
    // This dedicated probe only approves its fixed local test action, through the ordinary REST answer path.
    const details = JSON.stringify(input.details);
    if (input.kind !== 'permission' || !details.includes('bun test')) continue;
    const option = input.options.find((item) => item.kind === 'allow_once');
    if (!option) continue;
    void fetch(runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: input.requestId,
        outcome: 'answered',
        optionId: option.id,
      }),
    })
      .then((response) => {
        if (!response.ok) fail(new Error('Probe permission forwarding failed'));
      })
      .catch(fail);
  }
});
try {
  const accepted = (await handlers.get('agent_submit')!({
    agent: 'worker',
    prompt:
      'Use the ovh-probe skill to run the acceptance. Read the selected rule, call the acceptance MCP echo tool and run bun test. Include all three markers in the final answer. Do not change files.',
    idempotency_key: 'one-real-run',
  })) as { taskId: string };
  await completion;
  const result = runtime.agents.result(parseId('task', accepted.taskId));
  const actualTool = existsSync(evidence) ? readFileSync(evidence, 'utf8') : '';
  const report = {
    result,
    processIds,
    mcpEvidence: actualTool,
    attention: runtime.attention.snapshot(),
  };
  writeFileSync(join(root, 'acceptance-result.json'), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({
      state: result.state,
      rule: result.output.includes('RULE_SEEN_X7'),
      skill: result.output.includes('SKILL_USED_V4'),
      mcp: actualTool.includes('echo'),
      processIds,
      report: join(root, 'acceptance-result.json'),
    }),
  );
  if (
    result.state !== 'completed' ||
    !result.output.includes('RULE_SEEN_X7') ||
    !result.output.includes('SKILL_USED_V4') ||
    !actualTool.includes('echo')
  )
    throw new Error('Real-agent acceptance incomplete');
} finally {
  clearTimeout(timeout);
  unsubscribe();
  stopAttention();
  runtime.close();
}
