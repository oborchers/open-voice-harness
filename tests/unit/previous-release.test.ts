// TRANSITION CODE for the update from v0.14.0. Delete this test with previous-release-text.ts.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  updatedText,
  type OwnFile,
} from '../../packages/server/src/bootstrap/previous-release-text';

const released = (name: string) =>
  readFileSync(new URL(`../fixtures/release-v0.15.0/${name}`, import.meta.url), 'utf8');

/** The text without these lines, each of which has to stand in it. */
function without(text: string, ...changes: [string, string][]) {
  return changes.reduce((result, [from, to]) => {
    expect(result).toContain(from);
    return result.replace(from, to);
  }, text);
}

const off: [string, string] = ['titles = "off"\n', 'titles = false\n'];
const targets: [string, string] = ['[profile.voice_agent_targets]\nclaude = true\n', ''];
const summary: [string, string] = ['adapter = "none"\n', 'enabled = false\n'];
const gemini: [string, string][] = [
  ['transport = "websocket"\n', ''],
  ['interruptionSource = "provider"\n', ''],
];
const savedGemini: [string, string][] = [
  off,
  ['model = "gemini-4-live"\n', 'model = "gemini-live-1"\n'],
  ['transport = "websocket"\n', ''],
  ['interruptionSource = "local"\n', ''],
];
const changed: [string, OwnFile, [string, string][]][] = [
  ['profile.gpt', 'profile', [summary]],
  ['profile.gemini', 'profile', [...gemini, summary]],
  ['unlock.gpt', 'unlock', [targets]],
  ['unlock.gemini', 'unlock', [targets]],
  [
    'saved.gpt',
    'saved',
    [
      off,
      ['transport = "websocket"\n', ''],
      ['audioFormat = "pcm16"\n', ''],
      ['interruptionSource = "local"\n', ''],
    ],
  ],
  ['saved.gemini', 'saved', savedGemini],
];

test.each(changed)('%s of v0.14.0 loses exactly its old lines', (name, kind, changes) => {
  const source = released(`from-v0.14.0/${name}.toml`);
  const updated = updatedText(source, kind);
  expect(updated.stuck).toBe(false);
  expect(updated.text).toBe(without(source, ...changes));
  expect(updatedText(updated.text, kind)).toEqual({ text: updated.text, places: [], stuck: false });
});

test('an imported working folder of v0.14.0 loses the same lines in all its copies', () => {
  const source = released('from-v0.14.0/workspace.gemini.toml');
  const updated = updatedText(source, 'workspace');
  expect(updated.stuck).toBe(false);
  expect(updated.text).toBe(
    without(
      source,
      ...gemini,
      summary,
      ['[layers.unlock.profile.voice_agent_targets]\nclaude = true\n', ''],
      ...savedGemini,
    ),
  );
  expect(updatedText(updated.text, 'workspace').places).toEqual([]);
});

test('files that v0.15.0 wrote stay as they are', () => {
  for (const provider of ['gpt', 'gemini'])
    for (const kind of ['profile', 'unlock', 'saved'] as const) {
      const source = released(`${kind}.${provider}.toml`);
      expect(updatedText(source, kind)).toEqual({ text: source, places: [], stuck: false });
    }
});

test('comments, spacing, line ends and everything beside the old lines stay', () => {
  const source = [
    '# my profile',
    '[profile]',
    'prompt = """',
    '[profile.summary]',
    'adapter = "none"  # part of the prompt',
    '"""',
    'mcp_servers = [',
    '  \'one\', # ] adapter = "none"',
    ']',
    '',
    '[ profile . "summary" ] # header',
    '  adapter = "none"   # why it is off',
    '[profile.live.adapters.gemini-live]',
    "transport = 'websocket' # old",
    'voice = "Kore"',
    '',
  ].join('\r\n');
  const updated = updatedText(source, 'profile');
  expect(updated.stuck).toBe(false);
  expect(updated.text).toBe(
    source
      .replace('  adapter = "none"   #', '  enabled = false   #')
      .replace("transport = 'websocket' # old", '# old'),
  );
  expect(updated.places).toEqual([
    'line 12 (adapter in [profile.summary])',
    'line 14 (transport in [profile.live.adapters.gemini-live])',
  ]);
  expect(updatedText("[profile.summary]\nadapter = '''none'''", 'profile').text).toBe(
    '[profile.summary]\nenabled = false',
  );
});

test('a value that OVH did not write stays', () => {
  for (const source of [
    '[profile.summary]\nadapter = "responses"\n',
    '[profile.summary]\nadapter = "none"\nenabled = true\n',
    '[profile.live.adapters.gemini-live]\ninterruptionSource = "local"\ntransport = "webrtc"\n',
    '[profile.live.adapters.gpt-live]\ntransport = "websocket"\n',
    '[profile.voice_agent_targets]\nclaude = "yes"\n',
    '[[profile.summary]]\nadapter = "none"\n',
    'no TOML [',
  ])
    expect(updatedText(source, 'profile')).toEqual({ text: source, places: [], stuck: false });
  expect(
    updatedText('[profile.summary]\nadapter = "none"\nenabled = false\n', 'profile').text,
  ).toBe('[profile.summary]\nenabled = false\n');
});

test('a saved title source leaves the default, and its model lines go', () => {
  const source =
    '[live.modelRoles]\ntitles = "summary"\nsummaries = true\n\n[live.modelRoles.dispatcher]\nmodel = "a"\n\n[live.modelRoles.summary]\nmodel = "b"\n';
  expect(updatedText(source, 'saved').text).toBe('[live.modelRoles]\nsummaries = true\n\n\n');
});

test.each([
  ['unlock', 'profile.voice_agent_targets = { claude = true }\n'],
  ['unlock', '[profile]\nvoice_agent_targets.claude = true\n'],
  ['profile', 'profile.summary.adapter = "none"\n'],
] as const)('a form that OVH does not write is left to the user (%s %s)', (kind, source) => {
  const updated = updatedText(source, kind);
  expect(updated).toMatchObject({ text: source, stuck: true });
  expect(updated.places.length).toBeGreaterThan(0);
});
