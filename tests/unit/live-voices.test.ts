import { expect, test } from 'bun:test';
import type { LiveAuthorization, RuntimeConfig } from '@ovh/core/contracts';
import { defaultVoice } from '../../packages/live/src/default-voices';
import {
  geminiCallVoice,
  listGeminiVoices,
  pickGeminiVoice,
  type GeminiVoice,
} from '../../packages/live/src/gemini-voices';
import {
  callVoices,
  createVoiceCache,
  liveVoices,
} from '../../packages/server/src/bootstrap/live-voices';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';

const registry = liveRegistry();
const profile = {
  language: 'de',
  live: { adapter: 'gemini-live', adapters: {} },
} as unknown as RuntimeConfig['profile'];
const secrets = {
  registry: new Map([
    [
      'env',
      {
        get: () => Promise.resolve('made-up-key'),
        set: () => Promise.reject(new Error('No writes')),
      },
    ],
  ]),
} as unknown as Parameters<typeof liveVoices>[3];

const german = {
  id: 'de-de-assistant-1',
  display_name: 'Vera',
  language_code: 'de-DE',
  accent: 'Standard German',
  description: 'Calm and clear',
  persona: 'Assistant',
  context: 'Conversational / Edu',
};
const kore = {
  id: 'Kore',
  display_name: 'Kore',
  language_code: 'en-US',
  accent: 'General American',
};

/** Stands for Google's list: one page per language, the German one in two. */
function google(requests: string[], fail = false) {
  return async (url: string, authorization: LiveAuthorization) => {
    requests.push(url);
    expect(authorization.header).toBe('x-goog-api-key');
    expect(await authorization.secret()).toBe('made-up-key');
    if (fail) throw new Error('Unavailable');
    const query = new URL(url).searchParams;
    if (query.get('language_code') === 'en-US') return { voices: [kore] };
    if (query.get('page_token')) return { voices: [{ id: 'de-de-second' }] };
    return { voices: [german, { display_name: 'without an ID' }], next_page_token: 'more' };
  };
}

const list = (get: ReturnType<typeof google>) =>
  liveVoices(createVoiceCache(get), profile, registry, secrets);

test('reads every page of one language and states only what Google states', async () => {
  const requests: string[] = [];
  const voices = await listGeminiVoices(
    { secret: () => () => 'made-up-key', get: google(requests) },
    'de-DE',
  );
  expect(voices).toEqual([
    {
      value: 'de-de-assistant-1',
      label: 'Vera',
      language: 'de-DE',
      accent: 'Standard German',
      description: 'Calm and clear',
      context: 'Conversational / Edu',
    },
    { value: 'de-de-second', label: 'de-de-second' },
  ]);
  const first = new URL(requests[0]!);
  expect(first.pathname).toBe('/v1beta/voices');
  expect(Object.fromEntries(first.searchParams)).toEqual({
    type: 'prebuilt',
    language_code: 'de-DE',
    page_size: '1000',
  });
  expect(new URL(requests[1]!).searchParams.get('page_token')).toBe('more');
});

test('lists the voices of the language, then the built-in voices as Google describes them', async () => {
  const requests: string[] = [];
  const voices = list(google(requests));
  const german = await voices('gemini-live', 'de');
  expect(german).toMatchObject({
    language: 'de-DE',
    catalog: 'ready',
    defaultVoice: 'de-de-assistant-5',
  });
  // What Google recommends a voice for is no part of the shown list.
  expect(german.voices[0]).not.toHaveProperty('context');
  expect(german.languages).toContain('en-US');
  expect(german.voices.slice(0, 2).map(({ value }) => value)).toEqual([
    'de-de-assistant-1',
    'de-de-second',
  ]);
  expect(german.voices.find(({ value }) => value === 'Kore')).toEqual({
    value: 'Kore',
    label: 'Kore',
    language: 'en-US',
    accent: 'General American',
  });
  // Unknown stays unknown.
  expect(german.voices.find(({ value }) => value === 'Puck')).toEqual({
    value: 'Puck',
    label: 'Puck',
  });
  const reads = requests.length;
  await voices('gemini-live', 'de-DE');
  expect(requests).toHaveLength(reads);
});

test('names no default without a language, and picks one by rule for another language', async () => {
  const french = {
    id: 'fr-fr-agent-1',
    language_code: 'fr-FR',
    context: 'Conversational / Edu',
  };
  const voices = list((url) =>
    Promise.resolve({ voices: url.includes('language_code=fr-FR') ? [french] : [] }),
  );
  expect(await voices('gemini-live', 'fr')).toMatchObject({
    language: 'fr-FR',
    defaultVoice: 'fr-fr-agent-1',
  });
  const unconfigured = await voices('gemini-live', undefined);
  expect(unconfigured.language).toBe('en-US');
  expect(unconfigured).not.toHaveProperty('defaultVoice');
  const openai = await voices('gpt-live', undefined);
  expect(openai.language).toBe('en');
  expect(openai).not.toHaveProperty('defaultVoice');
  expect(await voices('fake', 'de')).toMatchObject({ voices: [], languages: [] });
});

const descriptor = (id: string) =>
  registry.definitions.find((definition) => definition.descriptor.id === id)!.descriptor;
const gemini = descriptor('gemini-live');

test('settings and calls share one list, and a call never waits for a kept one', async () => {
  const requests: string[] = [];
  const cache = createVoiceCache(google(requests));
  expect(callVoices(cache, profile, descriptor('gpt-live'), secrets)).toBeUndefined();
  await liveVoices(cache, profile, registry, secrets)('gemini-live', 'en-US');
  const reads = requests.length;
  const voices = callVoices(cache, profile, gemini, secrets)!;
  expect((await voices.known('en-US'))?.map(({ value }) => value)).toEqual(['Kore']);
  expect((await voices.read('en-US'))?.map(({ value }) => value)).toEqual(['Kore']);
  expect(requests).toHaveLength(reads);
  // Another conversation of the same server reads nothing again.
  await callVoices(cache, profile, gemini, secrets)!.read('en-US');
  expect(requests).toHaveLength(reads);
  await voices.read('en-US', true);
  expect(requests).toHaveLength(reads + 1);
});

test('a list that is not kept is read behind a call that does not need it', async () => {
  const answer = Promise.withResolvers<unknown>();
  let reads = 0;
  const cache = createVoiceCache(() => {
    reads++;
    return answer.promise;
  });
  const voices = callVoices(cache, profile, gemini, secrets)!;
  // Google has not answered, and the call is not held.
  expect(await voices.known('en-US')).toBeUndefined();
  expect(await voices.known('en-US')).toBeUndefined();
  expect(reads).toBe(1);
  answer.resolve({ voices: [kore] });
  await Bun.sleep(0);
  expect((await voices.known('en-US'))?.map(({ value }) => value)).toEqual(['Kore']);
});

test('a call that must pick a voice gives up on a slow list, and on one it cannot read', async () => {
  const silent = createVoiceCache(() => new Promise(() => {}));
  const started = performance.now();
  expect(await callVoices(silent, profile, gemini, secrets)!.read('en-US')).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(2500);
  const failing = createVoiceCache(google([], true));
  expect(await callVoices(failing, profile, gemini, secrets)!.read('en-US')).toBeUndefined();
  const keyless = callVoices(createVoiceCache(google([])), profile, gemini, {
    ...secrets,
    registry: new Map(),
  })!;
  expect(await keyless.read('en-US')).toBeUndefined();
  expect(await keyless.known('en-US')).toBeUndefined();
}, 10_000);

test('keeps the built-in voices when Google cannot be read', async () => {
  const fallback = await list(google([], true))('gemini-live', 'de-DE');
  expect(fallback.catalog).toBe('unavailable');
  expect(fallback.voices.map(({ value }) => value)).toContain('Kore');
  expect(fallback.voices.every((voice) => voice.language === undefined)).toBe(true);
});

test('gives the OpenAI voices in the same shape without a request', async () => {
  const requests: string[] = [];
  const voices = await list(google(requests))('gpt-live', 'en-GB');
  expect(voices).toMatchObject({ language: 'en-GB', catalog: 'ready', defaultVoice: 'halo' });
  expect(voices.languages).toContain('de');
  expect(voices.voices).toContainEqual({ value: 'juni', label: 'Juni', language: 'de' });
  expect(requests).toEqual([]);
  expect(list(google([]))('nobody', 'de')).rejects.toThrow('Unknown voice provider');
});

test('takes a fixed voice only where one was chosen', () => {
  expect(defaultVoice('gpt-live', 'de-AT')).toBe('juni');
  expect(defaultVoice('gpt-live', 'it')).toBeUndefined();
  expect(defaultVoice('gpt-live', undefined)).toBeUndefined();
  expect(defaultVoice('gemini-live', 'de')).toBe('de-de-assistant-5');
  expect(defaultVoice('gemini-live', 'de-CH')).toBe('de-de-assistant-5');
  expect(defaultVoice('gemini-live', 'fr-FR')).toBeUndefined();
  expect(defaultVoice('gemini-live', undefined)).toBeUndefined();
});

const french: GeminiVoice[] = [
  { value: 'fr-fr-agent-10', label: 'C', language: 'fr-FR', context: 'Conversational / Edu' },
  { value: 'fr-ca-agent-1', label: 'D', language: 'fr-CA', context: 'Conversational / Edu' },
  { value: 'fr-fr-agent-1', label: 'A', language: 'fr-FR', context: 'Enterprise Agent' },
  {
    value: 'fr-fr-agent-2',
    label: 'B',
    language: 'fr-FR',
    context: 'Enterprise Agent | Conversational / Edu',
  },
];

test('picks the first conversational voice of the language and region, else the first', () => {
  expect(pickGeminiVoice(french, 'fr-FR')).toBe('fr-fr-agent-2');
  expect(pickGeminiVoice(french.slice(2, 3), 'fr-FR')).toBe('fr-fr-agent-1');
  expect(pickGeminiVoice(french, 'it-IT')).toBeUndefined();
});

test('a call keeps its voice and replaces only one that Google no longer lists', async () => {
  const asked: string[] = [];
  const read = (voices: GeminiVoice[] | undefined) => ({
    known: (language: string) => {
      asked.push(`known ${language}`);
      return Promise.resolve(voices);
    },
    read: (language: string) => {
      asked.push(`read ${language}`);
      return Promise.resolve(voices);
    },
  });
  const listed = read(french);
  // Built-in and own voices are not in the library, so nothing is read for them.
  for (const voice of ['Kore', 'voice_abc123'])
    expect(await geminiCallVoice(voice, 'fr', listed)).toEqual({ voice });
  expect(await geminiCallVoice(undefined, undefined, listed)).toEqual({});
  expect(asked).toEqual([]);
  expect(await geminiCallVoice(undefined, 'fr', listed)).toEqual({ voice: 'fr-fr-agent-2' });
  expect(await geminiCallVoice('fr-fr-agent-10', 'en', listed)).toEqual({
    voice: 'fr-fr-agent-10',
  });
  // Only a voice that is still to be picked waits for the list.
  expect(asked).toEqual(['read fr-FR', 'known fr-FR']);
  expect(await geminiCallVoice('fr-fr-agent-7', 'en', listed)).toEqual({
    voice: 'fr-fr-agent-2',
    replaced: 'fr-fr-agent-7',
  });
  const german = [{ value: 'de-de-assistant-5', label: 'E', language: 'de-DE' }];
  expect(await geminiCallVoice('de-de-gone-1', 'de', read(german))).toEqual({
    voice: 'de-de-assistant-5',
    replaced: 'de-de-gone-1',
  });
  // An unread or empty list changes nothing.
  for (const voices of [undefined, []]) {
    expect(await geminiCallVoice('fr-fr-agent-7', 'fr', read(voices))).toEqual({
      voice: 'fr-fr-agent-7',
    });
    expect(await geminiCallVoice(undefined, 'fr', read(voices))).toEqual({});
  }
  expect(await geminiCallVoice(undefined, 'de', undefined)).toEqual({
    voice: 'de-de-assistant-5',
  });
});
