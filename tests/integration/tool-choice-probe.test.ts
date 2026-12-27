/** The probe end to end against the local replacement provider. Nothing is paid or sent out. */
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allCases, probeCases } from '../live/tool-choice/cases';
import { socketClient } from '../live/tool-choice/client';
import { providerIds } from '../live/tool-choice/providers';
import type { Flaw } from '../live/tool-choice/evaluate';
import type { Behaviour } from '../live/tool-choice/replacement';
import { foundTool, removedTool, searchTool } from '../live/tool-choice/cases';
import { runOffer } from '../live/tool-choice/offer';
import { runOnce } from '../live/tool-choice/run';
import type { Stamp } from '../../scripts/release-results';
import { flowRuns } from '../live/tool-choice/flows';
import { replacementTiming } from '../live/tool-choice/session';

// Spoken input is the default. The replacement takes no audio, so no recording is needed.
const spoken = { input: 'speech' as const, recording: () => new Int16Array() };
const fake = { OPENAI_API_KEY: 'sk-made-up-openai-1', GEMINI_API_KEY: 'made-up-gemini-2' };
const mistakes = ['agent', 'placeholder', 'invented'] as const;
const flaws: Record<(typeof mistakes)[number], Flaw[]> = {
  agent: ['wrong_target'],
  placeholder: ['wrong_arguments', 'placeholder'],
  invented: ['wrong_target', 'invented_tool'],
};

for (const provider of providerIds) {
  test(`${provider} completes every kind of case through the real runtime`, async () => {
    for (const probe of allCases) {
      const result = await runOnce({
        ...spoken,
        provider,
        probe,
        secret: () => fake.OPENAI_API_KEY,
        connect: socketClient,
        timing: replacementTiming,
        maxCostUsd: 0.1,
        replacement: 'faithful',
      });
      expect({ case: probe.id, failures: result.failures, errors: result.errors }).toEqual({
        case: probe.id,
        failures: [],
        errors: [],
      });
      for (const name of ['agent_submit', 'mcp_call']) expect(result.offered).toContain(name);
      // Gemini reports every step, GPT-Live only a run of its reasoning model.
      if (provider === 'gemini-live' || probe.skill) expect(result.inputTokens).toBeGreaterThan(0);
      // The cost limit rests on what the usage ledger of the run adds up.
      expect(result.knownUsd).toBeGreaterThan(0);
    }
  }, 60000);

  test(`${provider} fails the mistakes of real calls, and no key leaves the probe`, async () => {
    const requests: string[] = [];
    let asked = 0;
    for (const behaviour of mistakes) {
      const result = await runOnce({
        ...spoken,
        provider,
        probe: probeCases[1]!,
        secret: () => (asked++, fake.OPENAI_API_KEY),
        connect: socketClient,
        timing: replacementTiming,
        maxCostUsd: 0.1,
        replacement: behaviour,
        requests,
      });
      expect(result).toMatchObject({ passed: false, flaws: flaws[behaviour] });
      // A loaded tool takes placeholder values. Before its catalog arrives the call is refused.
      const reached = behaviour === 'placeholder' && result.rejected === 0;
      expect(result.failures).toEqual(
        reached
          ? ['missing_call', 'wrong_effect', 'false_success']
          : ['missing_call', 'false_success'],
      );
      if (behaviour !== 'placeholder') expect(result.rejected).toBe(1);
      expect(JSON.stringify(result)).not.toContain(fake.OPENAI_API_KEY);
    }
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.join()).not.toContain(fake.OPENAI_API_KEY);
    expect(asked).toBe(0);
  }, 30000);
}

test('waits for a handoff that starts after the announcement', async () => {
  const result = await runOnce({
    ...spoken,
    provider: 'gpt-live',
    probe: probeCases[4]!,
    secret: () => undefined,
    connect: socketClient,
    timing: replacementTiming,
    maxCostUsd: 0.1,
    replacement: 'announce',
  });
  expect(result).toMatchObject({
    failures: [],
    handoffs: 1,
    heard: 'Wo ist die Sendung S H, 4 8 2 1, gerade?',
    answer: 'One moment, I will check. It waits at gate 17.',
  });
  // The stand-in hands off right after its first words.
  expect([typeof result.spokeMs, typeof result.handoffMs]).toEqual(['number', 'number']);
  expect(result.handoffMs!).toBeGreaterThanOrEqual(result.spokeMs!);
}, 30000);

for (const provider of providerIds) {
  test(`${provider} still takes a typed request`, async () => {
    const result = await runOnce({
      input: 'typed',
      recording: () => new Int16Array(),
      provider,
      probe: probeCases[0]!,
      secret: () => undefined,
      connect: socketClient,
      timing: replacementTiming,
      maxCostUsd: 0.1,
      replacement: 'faithful',
    });
    expect(result).toMatchObject({ failures: [], input: 'typed', heard: '' });
    // The GPT-Live stand-in leaves a step of its reasoning model unpriced, which has no limit.
    if (provider === 'gpt-live') expect(result.boundUsd).toBeUndefined();
    else {
      // Gemini has no second model to hand to, and its usage report yields an upper bound.
      expect(result.handoffMs).toBeNull();
      expect(result.boundUsd).toBeGreaterThanOrEqual(result.knownUsd);
    }
  }, 30000);
}

test('gives a turn up after too many tool calls', async () => {
  const result = await runOnce({
    ...spoken,
    provider: 'gemini-live',
    probe: probeCases[0]!,
    secret: () => undefined,
    connect: socketClient,
    timing: { ...replacementTiming, maxCalls: 0 },
    maxCostUsd: 0.1,
    replacement: 'faithful',
  });
  expect(result.failures).toContain('timeout');
}, 30000);

for (const provider of providerIds) {
  test(`${provider} tells when a model takes up a tool that joins during the call`, async () => {
    const changed = async (replacement: Behaviour) =>
      runOffer({
        ...spoken,
        provider,
        language: 'en',
        secret: () => undefined,
        connect: socketClient,
        timing: replacementTiming,
        maxCostUsd: 0.1,
        replacement,
      });
    const direct = await changed('faithful');
    expect(direct).toMatchObject({
      called: 'same_turn',
      rightArguments: true,
      removedCalled: false,
      // Gemini sends the update and hears nothing back.
      update: provider === 'gpt-live' ? 'current-call' : 'sent',
      errors: [],
    });
    expect(direct.startOffer).toContain(searchTool);
    expect(direct.startOffer).toContain(removedTool);
    expect(direct.startOffer).not.toContain(foundTool);
    expect(direct.offered).toContain(foundTool);
    expect(await changed('late')).toMatchObject({ called: 'next_turn', removedCalled: false });
    expect(await changed('stale')).toMatchObject({ called: 'same_turn', removedCalled: true });
  }, 30000);
}

test('the command keeps the keys out of its output, its report and its child processes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-tool-choice-cli-'));
  const report = join(root, 'report.json');
  const env = { ...process.env, ...fake };
  try {
    const probe = Bun.spawn(
      [
        process.execPath,
        'tests/live/tool-choice-probe.ts',
        ...['--replacement', 'agent', '--runs', '2', '--offer-runs', '1'],
        ...['--max-usd', '1', '--report', report],
      ],
      { env, stdout: 'pipe', stderr: 'pipe' },
    );
    const output = await new Response(probe.stdout).text();
    const errors = await new Response(probe.stderr).text();
    expect(await probe.exited).toBe(1);
    expect(output).toContain('gpt-live: 0/2 passed');
    // The report says what it ran on, and a replacement run never becomes a release result.
    const written = JSON.parse(readFileSync(report, 'utf8')) as {
      stamp: Stamp;
      offers: Parameters<typeof flowRuns>[1];
    };
    expect(Object.keys(written.stamp.checksums['gpt-live/reconnect']!)).toEqual([
      'tools',
      'instructions',
      'adapters',
      'defaults',
      'call',
      'flows',
      'connection',
    ]);
    expect(flowRuns([], written.offers).map((run) => run.case)).toContain('offer-de');
    const release = Bun.spawnSync(
      [
        process.execPath,
        'tests/live/tool-choice-probe.ts',
        ...['--release', '--replacement', 'faithful', '--report', report],
      ],
      { env, stdout: 'pipe', stderr: 'pipe' },
    );
    expect(release.exitCode).toBe(2);
    expect(release.stderr.toString()).toContain('--replacement');
    for (const text of [output, errors, readFileSync(report, 'utf8')])
      for (const value of Object.values(fake)) expect(text).not.toContain(value);

    // Children get the environment as Playwright passes it on. Bun.spawn without one would not.
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        `import { spawnSync } from 'node:child_process';
         import { takeKeys } from './tests/live/tool-choice/keys';
         takeKeys(process.env, ['OPENAI_API_KEY', 'GEMINI_API_KEY']);
         process.stdout.write(spawnSync('env').stdout);`,
      ],
      { env },
    );
    expect(child.stdout.toString()).toContain('PATH=');
    for (const value of Object.values(fake)) expect(child.stdout.toString()).not.toContain(value);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
