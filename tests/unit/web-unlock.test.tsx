import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { fakes, type Fakes } from './web-fakes';
import { ApiError } from '../../apps/web/platform/api';

beforeAll(registerDom);
afterAll(unregisterDom);
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}
async function render(app: Fakes, pageName = 'Tools') {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  await key(control('Settings'));
  await click('Voice and preferences');
  await click(pageName);
}
/** Radix menus and tabs open from the keyboard in a DOM without pointer events. */
async function key(node: HTMLElement) {
  await act(async () => {
    node.focus();
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}
const page = () => document.body.textContent;
function control(name: string): HTMLElement {
  if (name === 'Search service') return document.querySelector('select[name=provider]')!;
  const found = [
    ...document.querySelectorAll<HTMLElement>('button, a, input, select, [role=menuitem]'),
  ].find((node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === name);
  if (!found) throw new Error(`No control named ${name}: ${page()}`);
  return found;
}
async function click(name: string) {
  await act(async () => {
    control(name).click();
    await Promise.resolve();
  });
  await settle();
}
const changes = (app: Fakes) =>
  app.log
    .filter((line) => line.startsWith('change '))
    .map((line) => JSON.parse(line.slice(7)) as unknown);

test.each([
  ['Agents', 'state/workspaces/current.toml'],
  ['Tools', 'profiles/office/unlock.toml'],
])('%s shows the file that saves changes without a profile label', async (name, file) => {
  const app = fakes();
  app.capabilities.file = file;
  await render(app, name);
  expect(page()).toContain(`Changes are saved to ${file}.`);
  expect(page()).not.toContain('This profile');
  expect(page()).not.toContain('on top of your profile.toml');
});

test('reading tools switch on at once, writing and shell tools ask first', async () => {
  const app = fakes();
  await render(app);
  expect(page()).toContain('Ask first requires approval for shell commands');
  await click('Read files');
  expect(changes(app)).toEqual([{ tools: { read: true } }]);
  await click('Run shell commands');
  expect(page()).toContain('run any command as you, including commands that delete data');
  await click('Cancel');
  expect(changes(app)).toHaveLength(1);
  await click('Run shell commands');
  await click('Turn on');
  expect(changes(app).at(-1)).toEqual({ tools: { bash: true } });
  expect(page()).toContain('Saved');
});

test('skill switches reflect the skillTools response and update the profile tool list', async () => {
  const app = fakes();
  app.capabilities.skillTools = [
    { name: 'skills_list', enabled: true },
    { name: 'skill_load', enabled: false },
  ];
  await render(app);
  expect(control('List skills').getAttribute('aria-checked')).toBe('true');
  expect(control('Load skills').getAttribute('aria-checked')).toBe('false');
  await click('Load skills');
  expect(changes(app)).toEqual([{ tools: { skill_load: true } }]);
});

test('agents are added, allowed to receive work and removed', async () => {
  const app = fakes();
  await render(app, 'Agents');
  expect(page()).toContain('Not found on this computer');
  await click('Add agent Claude Code');
  expect(changes(app)).toEqual([{ agents: { claude: true } }]);
  app.capabilities = {
    ...app.capabilities,
    agents: [
      { name: 'claude', detected: true, runner: true, handWork: false, configured: 'unlock' },
      { name: 'codex', detected: true, runner: false, handWork: false, configured: 'profile' },
    ],
    otherAgents: ['local'],
  };
  await click('Add agent Claude Code');
  expect(page()).toContain('Also configured: local');
  expect(page()).toContain('Configured in a settings file');
  await click('Let connected agents hand work to Claude Code');
  await click('Remove agent Claude Code');
  expect(changes(app).slice(-2)).toEqual([
    { handWork: { claude: true } },
    { agents: { claude: false } },
  ]);
});

test('search saves the chosen option, with a URL where the service needs one', async () => {
  const app = fakes();
  app.capabilities = {
    ...app.capabilities,
    search: { ...app.capabilities.search, hostedUnavailable: 'Not with this provider.' },
  };
  await render(app);
  expect(page()).toContain('Not with this provider.');
  expect((control('Hosted by your voice provider') as HTMLInputElement).disabled).toBe(true);
  await click('Your own search service');
  expect(page()).toContain('API keys');
  await click('Save search');
  expect(changes(app)).toEqual([{ search: { mode: 'builtin', provider: 'first' } }]);
  await click('Off');
  await click('Save search');
  expect(changes(app).at(-1)).toEqual({ search: { mode: 'off' } });
});

test('a configured search keeps its URL and key reference when saved again', async () => {
  const app = fakes();
  app.capabilities = {
    ...app.capabilities,
    search: {
      ...app.capabilities.search,
      mode: 'builtin',
      provider: 'own',
      base_url: 'http://localhost:8888/',
      api_key: 'env:SEARCH_KEY',
    },
  };
  await render(app);
  await click('Save search');
  expect(changes(app).at(-1)).toEqual({
    search: {
      mode: 'builtin',
      provider: 'own',
      base_url: 'http://localhost:8888/',
      api_key: 'env:SEARCH_KEY',
    },
  });
  await act(async () => {
    const select = control('Search service') as HTMLSelectElement;
    select.value = 'first';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
  expect(page()).toContain('First Search needs an API key.');
  expect(page()).toContain('After applying, see the active source or enter a key');
  expect(document.querySelector('a[href="/settings/api-keys"]')).not.toBeNull();
  await click('Save search');
  expect(changes(app).at(-1)).toEqual({ search: { mode: 'builtin', provider: 'first' } });
  await click('Hosted by your voice provider');
  await click('Save search');
  expect(changes(app).at(-1)).toEqual({ search: { mode: 'hosted' } });
});

test('hosted and custom search describe the effective integrations', async () => {
  for (const [mode, text] of [
    ['hosted', 'stays available next to hosted'],
    ['custom', 'Search is supplied by another integration.'],
  ] as const) {
    const app = fakes();
    app.capabilities = {
      ...app.capabilities,
      search: { ...app.capabilities.search, mode, provider: 'own' },
    };
    await render(app);
    expect(page()).toContain(text);
    expect(page()).not.toContain('Your profile file');
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
  }
});

test('a new token is shown once with commands that keep it out of the files', async () => {
  const app = fakes();
  await render(app, 'Agents');
  await click('Create token');
  expect(app.log).toContain('token {"action":"create","sender":"coding-agent","submit":false}');
  expect(page()).toContain('fixture-token');
  expect(page()).toContain('--bearer-token-env-var OVH_SENDER_TOKEN');
  expect(page()).toContain("'Authorization: Bearer ${OVH_SENDER_TOKEN}'");
  await click('Copy: Token');
  expect(app.env.values.get('clipboard')).toBe('fixture-token');
  app.env.copy = () => Promise.reject(new Error('denied'));
  await click('Copy: 1. In your terminal, run this and paste the token');
  expect(page()).toContain('Copying was blocked');
  app.capabilities = {
    ...app.capabilities,
    tokens: [{ id: 'tok_1', sender: 'laptop', submit: true }],
  };
  await click('Add agent Claude Code');
  await click('Renew token for laptop');
  await click('Revoke token for laptop');
  expect(app.log).toContain('token {"action":"revoke","id":"tok_1"}');
  expect(page()).not.toContain('fixture-token');
});

test('saved changes wait behind Apply, and refusals are explained', async () => {
  const app = fakes();
  app.capabilities = {
    ...app.capabilities,
    pending: true,
    busy: 'A voice call is running.',
    allTools: true,
    locked: ['tools'],
  };
  await render(app);
  expect(page()).toContain('Saved, not applied yet. A voice call is running.');
  expect(page()).toContain('A project setting controls this list.');
  expect(page()).toContain('There is no explicit tool list.');
  app.ports.api.applyCapabilities = () =>
    Promise.reject(new ApiError(409, 'A voice call is running. Apply again later.'));
  await click('Apply');
  expect(page()).toContain('Apply again later');
  app.ports.api.applyCapabilities = () => Promise.reject(new Error('offline'));
  await click('Apply');
  expect(page()).toContain('That did not work');
});

test('a remote browser and a failed load say what to do', async () => {
  const app = fakes();
  app.ports.api.capabilities = () => Promise.reject(new ApiError(403));
  const effective = app.ports.api.effectiveConfig.bind(app.ports.api);
  app.ports.api.effectiveConfig = async () => ({
    ...(await effective()),
    capabilities: { tools: [], agents: [], handWork: [] },
  });
  await render(app);
  expect(page()).toContain('open OVH at its local address');
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  const load = fakes();
  const working = load.ports.api.capabilities.bind(load.ports.api);
  load.ports.api.capabilities = () => Promise.reject(new Error('offline'));
  await render(load);
  expect(page()).toContain('could not be loaded');
  load.ports.api.capabilities = working;
  await click('Try again');
  expect(page()).toContain('Tools on this computer');
});

test('hosted capability pages show active rows and a profile path without edit controls', async () => {
  const app = fakes();
  app.ports.api.capabilities = () => Promise.reject(new ApiError(403));
  const effective = app.ports.api.effectiveConfig.bind(app.ports.api);
  app.ports.api.effectiveConfig = async () => ({
    ...(await effective()),
    capabilities: {
      profileFile: '~/.ovh/profiles/default/profile.toml',
      tools: [
        { label: 'read', value: true, source: 'unlock' },
        { label: 'bash', value: false, source: 'unlock' },
        { label: 'web_search', value: false, source: 'defaults' },
        { label: 'skills_list', value: true, source: 'defaults' },
        { label: 'skill_load', value: true, source: 'defaults' },
      ],
      agents: [
        { label: 'claude', value: true, source: 'profile' },
        { label: 'custom-agent', value: true, source: 'project-profile' },
      ],
      handWork: [{ label: 'claude', value: false, source: 'unlock' }],
    },
  });
  await render(app);
  const rows = () => [...document.querySelectorAll('main dl > div')].map((row) => row.textContent);
  const editControls = () =>
    document
      .querySelector('[aria-label="Read-only capability settings"]')!
      .querySelectorAll('button, input, select, [role="switch"]').length;
  expect(rows()).toContain('Read filesOnSource: unlock.toml');
  expect(rows()).toContain('Run shell commandsOffSource: unlock.toml');
  expect(rows()).toContain('Web searchOffSource: Default');
  expect(rows()).toContain('List skillsOnSource: Default');
  expect(rows()).toContain('Load skillsOnSource: Default');
  expect(page()).toContain('~/.ovh/profiles/default/profile.toml');
  expect(page()).not.toContain('local address');
  expect(editControls()).toBe(0);
  await click('Agents');
  expect(rows()).toContain('Claude CodeOnSource: profile.toml');
  expect(rows()).toContain('custom-agentOnSource: Project profile.toml');
  expect(rows()).toContain('Claude CodeOffSource: unlock.toml');
  expect(editControls()).toBe(0);
  expect(changes(app)).toEqual([]);
});
