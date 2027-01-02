/** The release check against stale, missing and failed results. Nothing is sent or paid. */
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { changedParts, checksum, checksums, type Checksum } from '../../scripts/release-checksum';
import { adapterFiles, commonFiles, connectionFiles, flowFiles } from '../../scripts/release-files';
import { liveAdapterDefinitions } from '@ovh/live';
import { gate, liveProviders } from '../../scripts/release-gate';
import { readResults, writeResults, type SlotResult } from '../../scripts/release-results';
import { coreFlows, coreSlots, flowRuns, type FlowRun } from '../live/tool-choice/flows';
import type { OfferResult } from '../live/tool-choice/offer';
import { newSetup } from '../live/tool-choice/new-setup';
import { providerIds } from '../live/tool-choice/providers';
import type { RunResult } from '../live/tool-choice/run';

type Current = (provider: string, flow: string) => Checksum;

/** A state of the code, with what `change` differs in every flow that has that part. */
const state =
  (change: Checksum = {}): Current =>
  (_provider, flow) => {
    const connected = coreFlows.some((entry) => entry.id === flow && entry.connection);
    const all = {
      tools: 't1',
      instructions: 'i1',
      adapters: 'a1',
      defaults: 'd1',
      call: 'c1',
      flows: 'f1',
      connection: 'n1',
      ...change,
    };
    const { connection, ...rest } = all;
    return connected ? { ...rest, connection } : rest;
  };
const current = state();
const stampOf = (sums: Current = current) => ({
  date: '2030-01-02',
  commit: 'abc',
  clean: true,
  checksums: Object.fromEntries(
    providerIds.flatMap((provider) =>
      coreFlows.map(({ id }) => [`${provider}/${id}`, sums(provider, id)]),
    ),
  ),
});
const stamp = stampOf();
const version = '1.2.3';

/** Every run of every slot of one provider, all hits. */
const passing = (provider: FlowRun['provider'] = 'gpt-live'): FlowRun[] =>
  coreSlots().flatMap((slot) =>
    Array.from({ length: slot.runs }, () => ({
      provider,
      model: newSetup(provider).model,
      case: slot.case,
      input: slot.input,
      hit: true,
      costUsd: 0.01,
      costComplete: true,
    })),
  );
/** Writes the results that these runs give, as the release mode saves them. */
function record(runs: FlowRun[], path: string, made = stamp, released = version): void {
  const results = new Map<string, SlotResult>();
  for (const run of runs) {
    const { flow } = coreSlots().find((slot) => slot.case === run.case)!;
    const key = `${run.case} ${run.input}`;
    const known = results.get(key) ?? {
      flow,
      case: run.case,
      input: run.input,
      model: run.model,
      version: released,
      date: made.date,
      commit: made.commit,
      checksum: made.checksums[`${run.provider}/${flow}`]!,
      runs: 0,
      hits: 0,
      unknown: 0,
      costUsd: 0,
      costComplete: true,
    };
    known.runs++;
    known.hits += Number(run.hit);
    results.set(key, known);
  }
  const file = readResults(runs[0]!.provider, path);
  file.results = [...results.values()];
  writeResults(file, path);
}
function folder<T>(use: (path: string) => T): T {
  const path = mkdtempSync(join(tmpdir(), 'ovh-release-'));
  try {
    return use(path);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}
const check = (path: string, now = current, released = version) =>
  gate({ providers: ['gpt-live'], folder: path, checksum: now, version: released });
test('every live provider of the product has a probe and needs a result', () => {
  expect(liveProviders()).toEqual([...providerIds]);
  folder((path) => {
    const outcome = gate({ providers: ['gpt-live', 'new-live'], folder: path, checksum: current });
    expect(outcome.open).toEqual(['gpt-live', 'new-live']);
    expect(outcome.lines).toContain(
      `new-live: NOT CHECKED, no result recorded for any of ${coreSlots().length} checks`,
    );
  });
});

test('passes with every core flow, each of them probed', () => {
  folder((path) => {
    record(passing(), path);
    const outcome = check(path);
    expect(outcome.open).toEqual([]);
    expect(outcome.lines[1]).toStartWith(`gpt-live: ${coreSlots().length} of `);
    expect(outcome.lines.join()).not.toContain('No probe yet');
  });
  for (const { id, probe } of coreFlows.filter((entry) => entry.probe)) {
    const checked = new Set(coreSlots().flatMap((slot) => (slot.flow === id ? [slot.input] : [])));
    expect([...checked]).toEqual(probe!.inputs ?? ['speech', 'typed']);
  }
});

test('the media connection makes only the flows that check it stale', () => {
  folder((path) => {
    record(passing(), path);
    const { open, lines } = check(path, state({ connection: 'n2' }));
    expect(open).toEqual(['gpt-live']);
    expect(lines.filter((line) => line.includes('stale'))).toEqual(
      ['interrupt', 'reconnect', 'first-answer'].flatMap((flow) =>
        ['de', 'en'].map(
          (language) =>
            `  ${flow}-${language} speech: stale, changed since the run of 2030-01-02: connection`,
        ),
      ),
    );
  });
});

test('stops on a stale, a missing, a short and a failed result and names each', () => {
  folder((path) => {
    const runs = passing().flatMap((run) => {
      if (run.case === 'own-de') return [];
      return run.case === 'session-de' && run.input === 'typed' ? { ...run, hit: false } : run;
    });
    const none = (run: FlowRun) => run.case === 'none-en' && run.input === 'speech';
    record([...runs.filter((run) => !none(run)), runs.find(none)!], path);
    const lines = check(path).lines;
    expect(check(path).open).toEqual(['gpt-live']);
    expect(lines).toContain('  own-de speech: not checked, no result');
    expect(lines).toContain('  session-de typed: failed, 0 of 3 runs hit');
    expect(lines).toContain('  session, all cases and inputs: FAILED the flow, 9 of 12 runs hit');
    expect(lines).toContain('  none-en speech: not checked, only 1 of 2 runs');
    const stale = check(path, state({ adapters: 'a2', tools: 't2' })).lines;
    expect(stale).toContain(
      '  catalog-de speech: stale, changed since the run of 2030-01-02: tools, adapters',
    );
  });
});

/** These runs with one miss in each of the named cases and inputs. */
function missed(runs: FlowRun[], ...slots: { case: string; input: string }[]): FlowRun[] {
  const left = [...runs];
  for (const slot of slots) {
    const at = left.findIndex(
      (run) => run.hit && run.case === slot.case && run.input === slot.input,
    );
    left[at] = { ...left[at]!, hit: false };
  }
  return left;
}
/** Passing runs with that many misses of one flow, each in another case or input. */
const missing = (flow: string, misses: number) =>
  missed(
    passing(),
    ...coreSlots()
      .filter((slot) => slot.flow === flow)
      .slice(0, misses),
  );
const judged = (runs: FlowRun[]) =>
  folder((path) => {
    record(runs, path);
    return check(path);
  });

test('holds each flow to its total over all cases and inputs', () => {
  expect(judged(missing('session', 1)).open).toEqual([]);
  const two = judged(missing('session', 2));
  expect(two.open).toEqual(['gpt-live']);
  expect(two.lines).toContain(
    '  session, all cases and inputs: FAILED the flow, 10 of 12 runs hit',
  );
  expect(judged(missing('offer', 2)).open).toEqual([]);
  expect(judged(missing('offer', 3)).lines).toContain(
    '  offer, all cases and inputs: FAILED the flow, 5 of 8 runs hit',
  );
});

test('leaves an excepted case out and shrinks the allowed misses with it', () => {
  folder((path) => {
    const exceptions = [{ case: 'session-de', input: 'typed', version, reason: 'Known open bug.' }];
    writeFileSync(join(path, 'gpt-live.json'), JSON.stringify({ exceptions }));
    const typed = coreSlots().filter((slot) => slot.flow === 'session' && slot.input === 'typed');
    record(missed(passing(), ...typed), path);
    expect(check(path).lines).toContain(
      '  session, all cases and inputs: FAILED the flow, 8 of 9 runs hit',
    );
  });
});

test('an exception with a reason lets one case through and stays visible', () => {
  folder((path) => {
    const file = join(path, 'gpt-live.json');
    const exceptions = [{ case: 'session-de', input: 'typed', version, reason: 'Known open bug.' }];
    writeFileSync(file, JSON.stringify({ provider: 'gpt-live', exceptions }));
    record(
      passing().filter((run) => run.case !== 'session-de'),
      path,
    );
    let lines = check(path).lines;
    expect(lines).toContain(
      '  session-de typed: EXCEPTION, not counted as passed: Known open bug.',
    );
    expect(lines).toContain('  session-de speech: not checked, no result');
    record(passing(), path);
    lines = check(path).lines;
    expect(check(path).open).toEqual([]);
    expect(lines[1]).toContain('1 excepted');

    for (const [wrong, message] of [
      [{ case: 'session-fr', version, reason: 'x' }, 'unknown case'],
      [{ case: 'session-de', input: 'sung', version, reason: 'x' }, 'unknown input'],
      [{ case: 'session-de', version, reason: ' ' }, 'needs a reason'],
      [{ case: 'session-de', reason: 'x' }, 'needs the version'],
    ] as const) {
      writeFileSync(file, JSON.stringify({ exceptions: [wrong] }));
      expect(() => check(path)).toThrow(message);
    }
  });
});

test('takes no result of another model than the one of a new setup', () => {
  folder((path) => {
    record(
      passing().map((run) => ({ ...run, model: 'gpt-live-1.1' })),
      path,
    );
    const { open, lines } = check(path);
    expect(open).toEqual(['gpt-live']);
    expect(lines).toContain(
      `  own-de speech: made with gpt-live-1.1, not the default model ${newSetup('gpt-live').model}`,
    );
  });
});

test('keeps a failure of this version in sight after the code changed', () => {
  folder((path) => {
    record(missing('session', 2), path);
    const changed = state({ tools: 't2' });
    expect(check(path, changed).lines).toContain(
      '  session: failed before on abc (2030-01-02), 10 of 12 runs hit, the code changed since',
    );
    expect(check(path, changed, '1.2.4').lines.join('\n')).not.toContain('failed before');
  });
});

test('counts an offer run as a hit only when the new tool is taken up at once', () => {
  const offer = (change: Partial<OfferResult>) =>
    ({
      provider: 'gemini-live',
      model: 'model',
      language: 'en',
      input: 'typed',
      called: 'same_turn',
      rightArguments: true,
      wrapped: false,
      removedChecked: true,
      removedCalled: false,
      knownUsd: 0.05,
      costComplete: false,
      turns: [{ finished: true }],
      ...change,
    }) as OfferResult;
  const scored = { ...offer({}), case: 'none-en', passed: false } as unknown as RunResult;
  const offers = [
    offer({}),
    offer({ called: 'next_turn' }),
    offer({ rightArguments: false }),
    offer({ wrapped: true }),
    offer({ removedChecked: false }),
    offer({ removedCalled: true }),
    offer({ turns: [{ finished: true }, { finished: false }] as OfferResult['turns'] }),
  ];
  const runs = flowRuns([scored], offers);
  expect(runs.map((run) => run.hit)).toEqual([
    false,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
  expect(runs[1]).toMatchObject({ case: 'offer-en', costUsd: 0.05, costComplete: false });
});

test('an exception counts for its own version only', () => {
  folder((path) => {
    const file = join(path, 'gpt-live.json');
    const exceptions = [
      { case: 'session-de', input: 'typed', version: '0.15.0', reason: 'Known open bug.' },
    ];
    writeFileSync(file, JSON.stringify({ exceptions }));
    record(
      passing().filter((run) => run.case !== 'session-de'),
      path,
    );
    expect(check(path, current, '0.15.0').lines).toContain(
      '  session-de typed: EXCEPTION, not counted as passed: Known open bug.',
    );
    const later = check(path, current, '0.16.0').lines;
    expect(later).toContain('  session-de typed: not checked, no result');
    expect(later).toContain('  session-de typed: EXPIRED exception, accepted for 0.15.0 only');
  });
});

/** A tree with one file for every pattern of the checksum and a small runtime schema. */
function tree(root: string) {
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const patterns = [commonFiles, adapterFiles, flowFiles].flatMap((lists) =>
    Object.values<string[]>(lists).flat(),
  );
  for (const pattern of [...patterns, ...connectionFiles])
    put(pattern.replace('{ts,js}', 'ts').replace('**/', '').replaceAll('*', 'x'), pattern);
  const schema = (description: string, route: string, field: string) =>
    put(
      'schemas/runtime.json',
      JSON.stringify({
        $defs: { Input: { properties: { a: { description: field } } }, Body: { route } },
        'x-agent-tools': { status: { input: 'Input', description } },
        'x-builtins': {},
        'x-typed-tools': {},
        'x-preview-tools': {},
        'x-mcp': {},
        'x-routes': { '/v1': { body: { $ref: '#/$defs/Body' } } },
      }),
    );
  schema('Status.', 'one', 'A.');
  return { put, schema };
}

test('finds every listed file of this repository', () => {
  const made = checksums();
  expect(Object.keys(made)).toHaveLength(
    providerIds.length * coreFlows.filter(({ probe }) => probe).length,
  );
  expect(Object.keys(made['gpt-live/reconnect']!)).toEqual(Object.keys(current('', 'reconnect')));
  expect(Object.keys(made['gemini-live/own']!)).toEqual(Object.keys(current('', 'own')));
});

test('changes the checksum with behaviour and the media connection, not with docs or routes', () => {
  folder((root) => {
    const { put, schema } = tree(root);
    const of = () => checksum('gpt-live', 'reconnect', root);
    const before = of();
    const changed = () => changedParts(before, of());
    put('apps/web/view.tsx', 'changed');
    put('docs/live-capabilities.md', 'changed');
    put('tests/live/tool-choice/report.ts', 'changed');
    schema('Status.', 'two', 'A.');
    expect(changed()).toEqual([]);
    schema('Status of a task.', 'two', 'A.');
    expect(changed()).toEqual(['tools']);
    schema('Status.', 'two', 'B.');
    expect(changed()).toEqual(['tools']);
    schema('Status.', 'one', 'A.');
    put('packages/live/src/gpt-live.ts', 'changed adapter');
    put('packages/core/src/settings/config.ts', 'new instructions');
    put('tests/live/tool-choice/disturbed.ts', 'changed flow');
    expect(changed()).toEqual(['instructions', 'adapters', 'flows']);
    // The microphone gate and the end of a peer are part of the connection.
    for (const path of [
      'apps/web/platform/device-capture.ts',
      'apps/web/platform/device.ts',
      'apps/web/platform/model.ts',
      'apps/web/worklet.ts',
    ]) {
      const was = of();
      put(path, 'changed microphone gate or peer end');
      expect(changedParts(was, of())).toEqual(['connection']);
    }
    rmSync(join(root, 'packages/core/src/envelope.ts'));
    expect(of).toThrow('No file matches');
  });
});

/** The slots that the gate calls stale after `change`, of passing results made before it. */
function staleAfter(change: (put: (path: string, text: string) => void) => void) {
  return folder((path) => {
    const root = join(path, 'tree');
    const { put } = tree(root);
    const now: Current = (provider, flow) => checksum(provider as FlowRun['provider'], flow, root);
    for (const provider of providerIds) record(passing(provider), path, stampOf(now));
    expect(gate({ folder: path, checksum: now, version }).open).toEqual([]);
    change(put);
    return providerIds.flatMap((provider) =>
      gate({ providers: [provider], folder: path, checksum: now, version })
        .lines.filter((line) => line.includes('stale'))
        .map((line) => `${provider} ${line.trim().split(/[- ]/)[0]}`),
    );
  });
}
const flowsOf = (stale: string[]) => [...new Set(stale)];
const everyFlow = (provider: string) =>
  coreFlows.filter(({ probe }) => probe).map(({ id }) => `${provider} ${id.split('-')[0]}`);

test('a change of one provider only leaves the results of the other one valid', () => {
  const stale = staleAfter((put) => put('packages/live/src/gemini-setup.ts', 'changed'));
  expect(flowsOf(stale)).toEqual(everyFlow('gemini-live'));
});

test('a change of one flow only leaves the results of the other flows valid', () => {
  const stale = staleAfter((put) => put('tests/live/tool-choice/disturbed.ts', 'changed'));
  expect(flowsOf(stale)).toEqual(
    providerIds.flatMap((provider) => [`${provider} interrupt`, `${provider} reconnect`]),
  );
});

test('a change of a model list leaves every result valid', () => {
  const stale = staleAfter((put) => {
    for (const name of ['gemini-models', 'model-catalogs', 'responses-models', 'registry'])
      put(`packages/live/src/${name}.ts`, 'changed');
  });
  expect(stale).toEqual([]);
});

/** Changed in place, as an edit of the product would, so the checksum reads it by itself. */
function geminiProduct() {
  const definition = liveAdapterDefinitions().find(
    ({ descriptor }) => descriptor.id === 'gemini-live',
  )!;
  const model = definition.descriptor.settings.find(({ key }) => key === 'model')!;
  return {
    model: model as { default?: string; options?: readonly { value: string; label: string }[] },
    settings: definition.setup!.settings as Record<string, unknown>,
  };
}

test('another default of the product makes that provider stale, a longer model list does not', () => {
  folder((root) => {
    tree(root);
    const of = () => providerIds.map((provider) => checksum(provider, 'own', root));
    const before = of();
    const changed = () => of().map((now, i) => changedParts(before[i]!, now));
    const { model, settings } = geminiProduct();
    const was = { ...model };
    const silence = settings['silenceDurationMs'];
    try {
      model.options = [...was.options!, { value: 'gemini-next', label: 'Next' }];
      expect(changed()).toEqual([[], []]);
      settings['silenceDurationMs'] = 500;
      expect(changed()).toEqual([[], ['defaults']]);
      settings['silenceDurationMs'] = silence;
      model.default = 'gemini-next';
      expect(changed()).toEqual([[], ['defaults']]);
    } finally {
      Object.assign(model, was);
      settings['silenceDurationMs'] = silence;
    }
    expect(changed()).toEqual([[], []]);
  });
});
