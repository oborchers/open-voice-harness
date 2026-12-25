import { expect, spyOn, test } from 'bun:test';
import { effectiveConfig, profileText } from '@ovh/core';
import type { LiveAdapterDescriptor, SlotResolver } from '@ovh/core/contracts';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import {
  dispatcherSecrets,
  liveSecrets,
  searchSecrets,
  summarySecrets,
} from '../../packages/server/src/bootstrap/secrets';
import { dispatcherAccess } from '../../packages/server/src/platform/model';
import { summaryTransport } from '../../packages/server/src/platform/summary';
import { searchWeb } from '@ovh/live';
import { livePeer, sdpOffer, recordSlots } from '../conformance/live';
import { foreignSlot } from '../fixtures/live-guardrails/foreign-slot';
import invalidField from '../fixtures/live-guardrails/bad-descriptor.json';
import missingAppendLimits from '../fixtures/live-guardrails/missing-append-limits.json';
import missingConformance from '../fixtures/live-guardrails/missing-conformance.json';
import missingCapability from '../fixtures/live-guardrails/missing-capability.json';
import { matrixRows } from '../conformance/live-matrix';
import { requireLiveCapabilities } from '../conformance/live-capability-coverage';
import { requireLiveConformance } from '../conformance/live-suite';

const signal = new AbortController().signal;

function secretFixture() {
  const reads: string[] = [];
  const profile = effectiveConfig([], false).values.profile;
  profile.secret_store = 'fixture';
  const options = {
    home: '/unused',
    registry: new Map([
      [
        'fixture',
        {
          get(name: string) {
            reads.push(name);
            return Promise.resolve('fixture:' + name);
          },
          set: () => Promise.resolve(),
        },
      ],
    ]),
  };
  return { profile, options, reads };
}

test('every registry entry binds actual connection calls to its own slots', async () => {
  const { profile, options, reads } = secretFixture();
  const registry = liveRegistry();
  try {
    for (const { descriptor } of registry.definitions) {
      const { id, secrets } = descriptor;
      profile.live = {
        adapter: id,
        adapters: {
          [id]: {
            ...(descriptor.settings.some(({ key }) => key === 'transport')
              ? { transport: 'websocket' }
              : {}),
            ...(descriptor.settings.some(({ key }) => key === 'responsesModel')
              ? { responsesModel: 'fixture' }
              : {}),
            secrets: Object.fromEntries(
              secrets.map(({ slot }) => [slot, 'secret:' + id + '-' + slot]),
            ),
          },
        },
      };
      profile.prompt = 'Fixture prompt.';
      const selection = registry.resolveLive(profile);
      const bound = liveSecrets(profile, descriptor, options);
      const guard = recordSlots(
        secrets.map(({ slot }) => slot),
        bound.resolve,
      );
      const peer = livePeer();
      const adapter = selection.create({ ...peer.ports, secret: guard.secret });
      const offset = reads.length;
      try {
        expect(reads.slice(offset)).toEqual([]);
        adapter.connect({
          ...selection.resolved.connection,
          instructions: profileText(profile.prompt),
          history: [],
          providerGen: 1,
        });
        await adapter.negotiate?.(sdpOffer);
        expect(guard.slots).toEqual(secrets.map(({ slot }) => slot));
        await Promise.all(peer.credentials);
        // Session creation and the sideband each read the key.
        expect([...new Set(reads.slice(offset))]).toEqual(
          secrets.map(({ slot }) => id + '-' + slot),
        );
        expect(() => bound.resolve('summary.api_key')).toThrow('Unknown secret slot');
      } finally {
        adapter.close();
      }
    }
  } finally {
    registry.close();
  }
});

test('dispatcher and summary use only their own credential slots on access', async () => {
  const { profile, options, reads } = secretFixture();
  profile.dispatcher = {
    adapter: 'openai-compatible',
    model: 'fixture',
    api_key: 'secret:dispatcher',
  };
  profile.summary = { adapter: 'responses', api_key: 'secret:summary' };
  const dispatch = recordSlots(['api_key'], dispatcherSecrets(profile, options).resolve);
  const summary = recordSlots(['api_key'], summarySecrets(profile, options).resolve);
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (_url: URL | RequestInfo, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture:summary');
        return Promise.resolve(Response.json({ fixture: true }));
      },
      { preconnect() {} },
    ),
  );
  try {
    expect(reads).toEqual([]);
    expect(await dispatcherAccess(profile.dispatcher, dispatch.secret).key()).toBe(
      'fixture:dispatcher',
    );
    expect(
      await summaryTransport(summary.secret, 'https://example.com').send('{}', signal),
    ).toEqual({ fixture: true });
    expect(reads).toEqual(['dispatcher', 'summary']);
    for (const guard of [dispatch, summary]) expect(guard.slots).toEqual(['api_key']);
    expect(() => summarySecrets(profile, options).resolve('dispatcher.api_key')).toThrow(
      'Unknown secret slot',
    );
    expect(() => dispatcherSecrets(profile, options).resolve('summary.api_key')).toThrow(
      'Unknown secret slot',
    );
  } finally {
    fetch.mockRestore();
  }
});

test('search resolves credentials only for keyed providers', async () => {
  const { profile, options, reads } = secretFixture();
  for (const provider of ['brave', 'tavily', 'exa', 'searxng', 'mcp'] as const) {
    const keyed = provider !== 'searxng' && provider !== 'mcp';
    const config = {
      provider,
      ...(keyed ? { api_key: 'secret:' + provider } : { base_url: 'https://example.com' }),
    };
    profile.tools = { search: config };
    const bound = searchSecrets(profile, options);
    const guard = recordSlots(keyed ? ['api_key'] : [], bound.resolve);
    const reply = { results: [], web: { results: [] } };
    const offset = reads.length;
    await searchWeb(
      config,
      { query: 'fixture' },
      {
        secret: guard.secret,
        http: (_url, init) => {
          if (keyed) expect(JSON.stringify(init.headers)).toContain('fixture:' + provider);
          return Promise.resolve(Response.json(reply));
        },
        mcp: () => Promise.resolve(reply),
      },
      signal,
    );
    expect(reads.slice(offset)).toEqual(keyed ? [provider] : []);
    expect(guard.slots).toEqual(keyed ? ['api_key'] : []);
    expect(() => bound.resolve('live.some-adapter.api_key')).toThrow('Unknown secret slot');
  }
});

test('the slot guard rejects the adapter that requests a foreign slot', () => {
  const { ports } = livePeer();
  const bound: SlotResolver = () => () => 'fixture';
  const guard = recordSlots(['api_key'], bound);
  expect(() => foreignSlot({ ...ports, secret: guard.secret })).toThrow(
    'Foreign slot: summary.api_key',
  );
  expect(guard.slots).toEqual(['summary.api_key']);
});

test('the descriptor guard rejects malformed schema, defaults, visibility and duplicate fields or slots', () => {
  const registry = liveRegistry();
  const base = registry.definitions[0]!;
  registry.close();
  const field = invalidField as LiveAdapterDescriptor['settings'][number];
  const check = (descriptor: Partial<LiveAdapterDescriptor>, reason: string) =>
    expect(() =>
      liveRegistry([{ ...base, descriptor: { ...base.descriptor, id: 'fixture', ...descriptor } }]),
    ).toThrow(reason);
  check({ id: 'constructor' }, 'Invalid Live adapter descriptor');
  for (const context of missingAppendLimits)
    check(
      { context: context as LiveAdapterDescriptor['context'] },
      'Context injection requires appendTokens',
    );
  check({ settings: [field] }, 'Invalid default: fixture');
  check({ settings: [{ ...field, default: 1 }] }, 'Invalid visibleWhen: fixture');
  check({ settings: [field, field] }, 'Duplicate Live adapter setting');
  const slot = { slot: 'api_key', required: true, label: 'Key' };
  check({ secrets: [slot, slot] }, 'Duplicate Live adapter secret slot');
  check(
    {
      settings: [
        {
          ...field,
          kind: 'choice',
          default: 'wrong',
          options: [{ value: 'right', label: 'Right' }],
        },
      ],
    },
    'Invalid default: fixture',
  );
  check({ settings: [{ ...field, kind: 'choice' }] }, 'Missing choices: fixture');
  const option = { value: 'choice', label: 'Choice' };
  check(
    { settings: [{ ...field, kind: 'choice', options: [option, option] }] },
    'Duplicate Live adapter choice',
  );
});

test('conformance guard fails for a registered ID with no suite', () => {
  const builtins = liveRegistry();
  const base = builtins.definitions[0]!;
  builtins.close();
  const fixture = liveRegistry([
    { ...base, descriptor: { ...base.descriptor, ...missingConformance } },
  ]);
  try {
    expect(() =>
      requireLiveConformance(fixture.definitions.map(({ descriptor }) => descriptor.id)),
    ).toThrow('Missing Live conformance for ' + missingConformance.id);
  } finally {
    fixture.close();
  }
});

test('conformance guard fails when a declared capability lacks a probe on one transport', () => {
  const registry = liveRegistry();
  const descriptor = registry.definitions.find(
    ({ descriptor }) => descriptor.id === 'gpt-live',
  )!.descriptor;
  registry.close();
  expect(() => requireLiveCapabilities(descriptor, missingCapability)).toThrow(
    'Missing Live capability probe for gpt-live on webrtc with gpt-live-1.2: model:gpt-live-1.2',
  );
});

test('the capability matrix rejects differences without a reason', async () => {
  const markdown = await Bun.file('tests/fixtures/live-guardrails/missing-matrix-reason.md').text();
  expect(() => matrixRows(markdown, 'sample')).toThrow(
    'Missing reason in Live matrix for sample: Transports',
  );
});
