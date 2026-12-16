import {
  summaryAccess,
  textTitleCredentialAvailable,
} from '../../packages/server/src/bootstrap/summary-access';
import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { nativeSummaryModelConfig } from '@ovh/live';
import type { ModelConfig, RuntimeConfig } from '@ovh/core/contracts';
import {
  applyModelRoles,
  loadModelRoles,
  modelConnectionSettings,
  updateModelRoles,
} from '../../packages/server/src/bootstrap/model-role-connections';
import {
  summaryConnection,
  summariesEnabled,
} from '../../packages/server/src/bootstrap/summary-connection';
import {
  titleCredentialReference,
  titleModelEvidence,
} from '../../packages/server/src/bootstrap/title-model';
import { validateSummaryProfile } from '../../packages/server/src/bootstrap/summary';
import { summarySecrets } from '../../packages/server/src/bootstrap/secrets';

function configured(dispatcher?: ModelConfig, summary?: RuntimeConfig['profile']['summary']) {
  return effectiveConfig(
    [
      {
        name: 'global',
        value: { config_version: 1, profile: { dispatcher, summary, live: { adapter: 'fake' } } },
      },
    ],
    false,
  );
}
const native: ModelConfig = { adapter: 'openai', model: 'gpt-6-luna', api_key: 'env:SHARED' };

test('native credential offers a disabled summary connection and independent priced title choice', () => {
  const base = configured(native);
  expect(modelConnectionSettings(base, base, 'summary')?.choices).toEqual([
    expect.objectContaining({ model: 'gpt-6-luna', titleEligible: true }),
  ]);
  expect(summaryConnection(base.values.profile)).toMatchObject({
    enabled: false,
    credentialSource: 'dispatcher',
  });
  expect(titleModelEvidence(native)).toEqual({
    window: 1_050_000,
    input: 0.1 / 1_000_000,
    output: 0.0000005,
  });
  expect(
    titleCredentialReference({ ...base.values.profile, conversation_title_model: 'summary' }),
  ).toBe('summary.api_key');
  expect(summariesEnabled(base.values.profile)).toBe(false);
  const profile = structuredClone(base.values.profile);
  const next = updateModelRoles(profile, undefined, { summaries: true, titles: 'summary' });
  applyModelRoles(profile, next);
  expect(summariesEnabled(profile)).toBe(true);
  expect(profile.summary?.api_key).toBeUndefined();
  applyModelRoles(profile, { summaries: false });
  expect(summariesEnabled(profile)).toBe(false);
  expect(titleCredentialReference(profile)).toBe('summary.api_key');
});

test('matching model IDs on custom providers or endpoints never imply native prices or credentials', () => {
  for (const dispatcher of [
    { ...native, adapter: 'openai-compatible' },
    { ...native, base_url: 'https://other.invalid/v1' },
    { ...native, base_url: 'https://api.openai.com/v1/other' },
    { ...native, api: 'chat-completions' },
  ] satisfies ModelConfig[]) {
    const profile = configured(dispatcher).values.profile;
    expect(summaryConnection(profile)).toBeUndefined();
    expect(titleModelEvidence(dispatcher)).toBeUndefined();
    expect(() => updateModelRoles(profile, undefined, { summaries: true })).toThrow('compatible');
    expect(() =>
      validateSummaryProfile({
        ...profile,
        summary: { adapter: 'responses', credentialSource: 'dispatcher' },
      }),
    ).not.toThrow();
  }
  expect(titleModelEvidence({ ...native, model: 'gpt-6.1-terra' })).toBeUndefined();
});

test('legacy and separate summary configurations keep model, metadata and original credential reference', async () => {
  const summary = {
    adapter: 'responses',
    model: 'legacy-summary',
    api_key: 'env:SEPARATE',
    contextWindowTokens: 4096,
    inputUsdPerMillion: 1,
    outputUsdPerMillion: 2,
  };
  const base = configured(native, summary);
  const profile = structuredClone(base.values.profile);
  const override = updateModelRoles(profile, undefined, { summaries: false });
  applyModelRoles(profile, override);
  expect(profile.summary).toEqual({ ...summary, enabled: false });
  expect(loadModelRoles(base.values.profile, override)).toEqual(override);
  const reset = updateModelRoles(base.values.profile, override, { summaries: null });
  const restored = structuredClone(base.values.profile);
  applyModelRoles(restored, reset);
  expect(restored.summary).toEqual(summary);
  expect(summariesEnabled(restored)).toBe(true);
  const requested: string[] = [];
  const slots = summarySecrets(profile, {
    home: '.',
    registry: new Map([
      [
        'env',
        {
          get: (name) => {
            requested.push(name);
            return Promise.resolve('synthetic');
          },
          set: async () => {},
        },
      ],
    ]),
  });
  expect(await slots.resolve('api_key')()).toBe('synthetic');
  expect(requested).toEqual(['SEPARATE']);
});

test('reused dispatcher credentials retain the dispatcher secret store and never copy the key', async () => {
  const profile = configured({ ...native, api_key: 'secret:shared-model', secret_store: 'fixture' })
    .values.profile;
  const requested: string[] = [];
  const slots = summarySecrets(profile, {
    home: '.',
    registry: new Map([
      [
        'fixture',
        {
          get: (name) => {
            requested.push(name);
            return Promise.resolve('synthetic');
          },
          set: () => Promise.reject(Error('Must not copy credentials')),
        },
      ],
    ]),
  });
  expect([...slots.entries].map(([reference, slot]) => [reference, slot.store, slot.name])).toEqual(
    [['summary.api_key', 'fixture', 'shared-model']],
  );
  expect(await slots.resolve('api_key')()).toBe('synthetic');
  expect(requested).toEqual(['shared-model']);
});

test('exact native dispatcher evidence supports a summary model independently of a simultaneous text model change', () => {
  const base = configured({
    ...native,
    model: 'gpt-6.1-terra',
    context_window_tokens: 12000,
    input_cost_per_token: 0.000002,
    output_cost_per_token: 0.000008,
  });
  const settings = modelConnectionSettings(base, base, 'summary');
  expect(settings?.choices.find((choice) => choice.model === 'gpt-6.1-terra')?.titleEligible).toBe(
    true,
  );
  const override = updateModelRoles(base.values.profile, undefined, {
    dispatcher: { model: 'gpt-6.2-sol' },
    summary: { model: 'gpt-6.1-terra' },
    summaries: true,
  });
  const effective = structuredClone(base.values.profile);
  applyModelRoles(effective, override);
  expect(effective.summary).toMatchObject({
    model: 'gpt-6.1-terra',
    contextWindowTokens: 12000,
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 8,
    enabled: true,
  });
  expect(effective.dispatcher?.context_window_tokens).toBeUndefined();
  expect(() => validateSummaryProfile(effective)).not.toThrow();
  const reloaded = structuredClone(base.values.profile);
  applyModelRoles(reloaded, loadModelRoles(base.values.profile, override));
  expect(reloaded.summary).toEqual(effective.summary);
});

test('a separate summary model keeps its own rates when the dispatcher shares its model ID', () => {
  const base = configured(
    {
      ...native,
      model: 'gpt-6.1-terra',
      context_window_tokens: 12000,
      input_cost_per_token: 0.000002,
      output_cost_per_token: 0.000008,
    },
    {
      adapter: 'responses',
      model: 'gpt-6.1-terra',
      api_key: 'env:SEPARATE',
      contextWindowTokens: 4096,
      inputUsdPerMillion: 1,
      outputUsdPerMillion: 3,
    },
  );
  const profile = structuredClone(base.values.profile);
  applyModelRoles(
    profile,
    updateModelRoles(profile, undefined, {
      summary: { reasoningEffort: 'high' },
      summaries: false,
    }),
  );
  expect(profile.summary).toMatchObject({
    api_key: 'env:SEPARATE',
    contextWindowTokens: 4096,
    inputUsdPerMillion: 1,
    outputUsdPerMillion: 3,
  });
});

test('opting into summaries or summary titles pins the current source without losing model options', () => {
  const base = configured(native).values.profile;
  for (const optIn of [{ summaries: true }, { titles: 'summary' }] as const) {
    const saved = updateModelRoles(base, undefined, {
      summary: { model: 'gpt-6-luna', reasoningEffort: 'high' },
      ...optIn,
    });
    expect(saved.summary).toEqual({ credentialSource: 'dispatcher', reasoningEffort: 'high' });
    const removed = { ...base };
    delete removed.dispatcher;
    expect(loadModelRoles(removed, saved).summary?.credentialSource).toBe('dispatcher');
  }
  const separate = configured(native, { adapter: 'responses', api_key: 'env:SEPARATE' }).values
    .profile;
  expect(
    updateModelRoles(separate, undefined, { titles: 'summary' }).summary?.credentialSource,
  ).toBe('summary');
  const explicit = updateModelRoles(
    base,
    { summary: { credentialSource: 'dispatcher', reasoningEffort: 'low' } },
    { summaries: true },
  );
  expect(explicit.summary).toEqual({ credentialSource: 'dispatcher', reasoningEffort: 'low' });
  const local = configured(native, { adapter: 'fake' }).values.profile;
  expect(updateModelRoles(local, undefined, { summaries: true }).summary).toBeUndefined();
});

test('lost native summary model evidence retains the saved model and billing source instead of inheriting another', () => {
  const original = configured({
    ...native,
    model: 'gpt-6.1-terra',
    context_window_tokens: 4096,
    input_cost_per_token: 0.000002,
    output_cost_per_token: 0.000008,
  }).values.profile;
  const saved = updateModelRoles(original, undefined, {
    summary: { model: 'gpt-6.1-terra' },
    summaries: true,
    titles: 'summary',
  });
  const next = configured(native).values.profile;
  const restored = loadModelRoles(next, saved);
  expect(restored.summary).toEqual({ model: 'gpt-6.1-terra', credentialSource: 'dispatcher' });
  applyModelRoles(next, restored);
  expect(next.summary).toMatchObject({
    model: 'gpt-6.1-terra',
    credentialSource: 'dispatcher',
    enabled: true,
  });
  expect(titleCredentialReference(next)).toBeUndefined();
  const stopped = updateModelRoles(original, saved, { summaries: false });
  expect(stopped.summary?.credentialSource).toBe('dispatcher');
  expect(stopped.titles).toBe('summary');
});

test('native title evidence adds only model metadata and leaves unset saving options to the provider', () => {
  const priced = nativeSummaryModelConfig(native);
  expect(priced.context_window_tokens).toBe(1_050_000);
  expect(priced.input_cost_per_token).toBe(0.1 / 1_000_000);
  expect(priced.output_cost_per_token).toBe(0.5 / 1_000_000);
  expect(Object.hasOwn(priced, 'store')).toBe(false);
  expect(Object.hasOwn(priced, 'max_output_tokens')).toBe(false);
  expect(nativeSummaryModelConfig({ ...native, store: true }).store).toBe(true);
});

test('native text title access follows the dispatcher binding even when its shared choice has another source name', () => {
  const profile = configured(native).values.profile;
  expect(
    textTitleCredentialAvailable(profile, {
      available: true,
      credentialChoices: [{ source: 'voice', available: true, sharedWith: ['dispatcher'] }],
    }),
  ).toBe(true);
  expect(
    textTitleCredentialAvailable(profile, {
      available: true,
      credentialChoices: [
        { source: 'voice', available: true },
        { source: 'dispatcher', available: false },
      ],
    }),
  ).toBe(false);
  expect(
    textTitleCredentialAvailable(
      configured({ ...native, adapter: 'openai-compatible', base_url: 'http://localhost:9000/v1' })
        .values.profile,
      { available: false },
    ),
  ).toBe(true);
});

test('local summaries and an unavailable separate summary key keep a valid native text title credential visible', async () => {
  const options = {
    home: '.',
    registry: new Map([
      [
        'env',
        {
          get: (name: string) => Promise.resolve(name === 'SHARED' ? 'synthetic' : undefined),
          set: () => Promise.resolve(),
        },
      ],
    ]),
  };
  for (const summary of [{ adapter: 'fake' }, { adapter: 'responses', api_key: 'env:ABSENT' }]) {
    const profile = configured(native, summary).values.profile;
    const access = await summaryAccess(options)(profile, profile);
    expect(textTitleCredentialAvailable(profile, access)).toBe(true);
    expect(access.available).toBe(summary.adapter === 'fake');
  }
});
