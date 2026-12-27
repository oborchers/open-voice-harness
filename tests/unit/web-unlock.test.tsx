import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { fakes, type Fakes } from './web-fakes';
import { ApiError } from '../../apps/web/platform/api';
import type { AgentCheck, AgentSettingsTarget, CodingAgentTokenResult } from '@ovh/core/contracts';

afterAll(unregisterDom);
registerDom();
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
/** A row of the agent list: its name, and the line under it. */
async function openAgent(label: string) {
  const row = [...document.querySelectorAll<HTMLElement>('li > button')].find(
    (node) => node.querySelector('span span')?.textContent === label,
  );
  if (!row) throw new Error(`No agent row ${label}: ${page()}`);
  await act(async () => {
    row.click();
    await Promise.resolve();
  });
  await settle();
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
  expect(page()).toContain('Install Codex and make it available');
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
  expect(page()).toContain('local');
  expect(page()).toContain('Configured in a settings file');
  await openAgent('Claude Code');
  await click('Let connected agents hand work to Claude Code');
  await click('Remove agent Claude Code');
  expect(changes(app).slice(-2)).toEqual([
    { handWork: { claude: true } },
    { agents: { claude: false } },
  ]);
});

test('agents that are not installed wait under More agents with a link to their maker', async () => {
  const app = fakes();
  app.capabilities.agents = [
    { name: 'opencode', detected: true, runner: true, handWork: false },
    { name: 'goose', detected: false, runner: true, handWork: false },
  ];
  await render(app, 'Agents');
  const more = document.querySelector('details')!;
  expect(more.open).toBe(false);
  expect(more.textContent).toContain('Install Goose and make it available');
  expect(more.textContent).not.toContain('OpenCode');
  expect(more.querySelector('a')!.getAttribute('href')).toBe('https://goose-docs.ai/');
  expect(page()).toContain('tasks run on OpenCode’s own free models.');
  await click('Add agent OpenCode');
  expect(changes(app)).toEqual([{ agents: { opencode: true } }]);
});

test('agent actions, checks and default choices reflect the active route', async () => {
  const app = fakes();
  const local: AgentSettingsTarget = {
    name: 'codex',
    source: 'Settings',
    executionRoute: 'agent_managed',
    workingFolder: '/fixture/usual',
    folderSource: 'OVH working folder',
    voice: 'allowed',
    handWork: false,
    recovery: 'lost',
    check: true,
    actions: ['questions', 'permissions', 'cancel', 'working-folder'],
  };
  app.capabilities.agents = [
    { name: 'codex', detected: true, runner: true, handWork: false, configured: 'unlock' },
    { name: 'pi', detected: true, runner: false, handWork: false },
  ];
  app.capabilities.agentTargets = [
    local,
    {
      name: 'relay',
      source: 'Profile settings',
      executionRoute: 'unknown',
      voice: 'allowed',
      handWork: true,
      recovery: 'reattach',
      check: false,
      actions: ['follow-up'],
    },
    {
      name: 'paused',
      source: 'Project configuration',
      executionRoute: 'unknown',
      voice: 'disabled',
      handWork: false,
      check: true,
      actions: [],
    },
    {
      name: 'offline',
      source: 'Global configuration',
      executionRoute: 'direct_model_api',
      voice: 'disabled',
      handWork: false,
      check: false,
      actions: [],
    },
  ];
  const check = Promise.withResolvers<AgentCheck>();
  const checked: string[] = [];
  app.ports.api.checkAgent = (name) => {
    checked.push(name);
    return check.promise;
  };
  await render(app, 'Agents');
  expect(page()).toContain('Install Node.js for npx');
  const details = async (name: string, ...texts: string[]) => {
    await openAgent(name);
    for (const text of texts) expect(page()).toContain(text);
  };
  await details('relay', 'the adapter can attempt to reconnect', 'no check that can run without');
  await click('All agents');
  await details('paused', 'The active voice configuration cannot send work');
  await click('All agents');
  await details('offline', 'The active voice configuration cannot send work');
  await click('All agents');
  await details('Codex', '/fixture/usual', 'Restart: OVH cannot reconnect');
  await click('Check connection for codex');
  expect(page()).toContain('Checking the adapter');
  await click('Check connection for codex');
  expect(checked).toEqual(['codex']);
  await act(async () => {
    check.resolve({ status: 'passed', detail: 'Fixture handshake' });
    await check.promise;
  });
  await settle();
  expect(page()).toContain('Fixture handshake');
  app.ports.api.checkAgent = () => Promise.reject(new Error('offline'));
  await click('Check connection for codex');
  expect(page()).toContain('Check that it is running and try again');
  await click('All agents');

  const picker = document.querySelector('select')!;
  expect(Array.from(picker.options).map(({ value }) => value)).toEqual(['', 'codex', 'relay']);
  await act(async () => {
    picker.value = 'codex';
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    await Promise.resolve();
  });
  await settle();
  expect(app.log).toContain('select agent codex');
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

test('a chosen search service and its typed URL survive a change made elsewhere', async () => {
  const app = fakes();
  await render(app);
  await click('Your own search service');
  const change = async (node: HTMLElement, value: string, type: string) => {
    await act(async () => {
      const prototype = Object.getPrototypeOf(node) as object;
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, value);
      node.dispatchEvent(new Event(type, { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
  };
  const url = () => document.querySelector<HTMLInputElement>('input[name=url]')!;
  await change(control('Search service'), 'own', 'change');
  await change(url(), 'http://localhost:8888/', 'input');
  app.capabilities = {
    ...app.capabilities,
    search: { ...app.capabilities.search, mode: 'hosted' },
  };
  await act(async () => {
    app.events().reconnected?.();
    await Promise.resolve();
  });
  await settle();
  expect(url().value).toBe('http://localhost:8888/');
  await click('Save search');
  expect(changes(app).at(-1)).toEqual({
    search: { mode: 'builtin', provider: 'own', base_url: 'http://localhost:8888/' },
  });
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

async function openAccess(app: Fakes) {
  await render(app, 'Agents');
  const access = [...document.querySelectorAll<HTMLButtonElement>('main button')].find(
    (button) => button.textContent.trim() === 'Access to this server',
  );
  await act(async () => {
    access?.click();
    await Promise.resolve();
  });
  await settle();
}

test('a server on another address names it in the plugin steps', async () => {
  const app = fakes();
  app.capabilities = { ...app.capabilities, mcpUrl: 'http://127.0.0.1:9999/mcp' };
  await openAccess(app);
  await click('Create token');
  expect(page()).toContain('OVH MCP address');
  expect(page()).toContain('codex mcp add ovh --url http://127.0.0.1:9999/mcp');
});

test('a new token is shown once with commands that keep it out of the files', async () => {
  const app = fakes();
  await openAccess(app);
  expect(app.ports.env.route.path()).toBe('/settings/client-access');
  await click('Create token');
  expect(app.log).toContain('token {"action":"create","sender":"coding-agent","submit":false}');
  expect(page()).toContain('fixture-token');
  expect(page()).toContain('--bearer-token-env-var OVH_SENDER_TOKEN');
  expect(page()).toContain("'Authorization: Bearer ${OVH_SENDER_TOKEN}'");
  expect(page()).toContain('claude plugin install ovh@open-voice-harness');
  expect(page()).toContain('codex plugin add ovh@open-voice-harness');
  expect(page()).toContain('/plugin configure ovh@open-voice-harness');
  expect(page()).not.toContain('OVH MCP address');
  expect(page()).not.toContain('codex mcp add ovh --url http://127.0.0.1:9999');
  await click('Copy: Token');
  expect(app.env.values.get('clipboard')).toBe('fixture-token');
  app.env.copy = () => Promise.reject(new Error('denied'));
  await click('Copy: 1. In your terminal, run this and paste the token');
  expect(page()).toContain('Copying was blocked');
  await click('Close token details');
  expect(page()).not.toContain('fixture-token');
  expect(document.activeElement === document.querySelector('input[name=sender]')).toBe(true);
  await click('Create token');
  await click('Agents');
  expect(page()).not.toContain('fixture-token');
});

test('replace and revoke actions identify the correct same-name token before changing access', async () => {
  const app = fakes();
  app.capabilities.tokens = [
    { id: 'tok_1', sender: 'laptop', submit: true },
    { id: 'tok_2', sender: 'laptop', submit: false },
  ];
  await render(app, 'Access to this server');
  await click('Replace token for laptop (tok_1)');
  expect(page()).toContain('The old token stops working');
  await click('Confirm replace token for laptop (tok_1)');
  expect(app.log).toContain('token {"action":"rotate","id":"tok_1"}');
  await click('Close token details');
  expect(document.activeElement === control('Replace token for laptop (tok_1)')).toBe(true);
  await click('Revoke token for laptop (tok_1)');
  expect(page()).toContain('its open question answers or job results');
  await click('Cancel');
  expect(document.activeElement === control('Revoke token for laptop (tok_1)')).toBe(true);
  await click('Revoke token for laptop (tok_2)');
  await click('Confirm revocation for laptop (tok_2)');
  expect(app.log).toContain('token {"action":"revoke","id":"tok_2"}');
  expect(page()).not.toContain('fixture-token');
});

test('revoking a configured bearer reports a refusal and a retry moves focus out of the removed row', async () => {
  const app = fakes();
  app.capabilities.tokens = [{ id: 'configured', sender: 'configured', submit: false }];
  app.ports.api.clientAccess = () =>
    Promise.resolve({
      authMode: 'none',
      editable: true,
      configuredId: 'tok_configured',
      issued: [],
    });
  app.ports.api.codingAgentToken = () =>
    Promise.reject(new ApiError(409, 'Retry from the server.'));
  await render(app, 'Access to this server');
  await click('Revoke token for configured token (tok_configured)');
  await click('Confirm revocation for configured token (tok_configured)');
  expect(page()).toContain('Retry from the server.');
  expect(
    document.activeElement === control('Revoke token for configured token (tok_configured)'),
  ).toBe(true);
  app.capabilities.tokens = [];
  app.ports.api.codingAgentToken = () => Promise.resolve({ settings: app.capabilities });
  await click('Revoke token for configured token (tok_configured)');
  await click('Confirm revocation for configured token (tok_configured)');
  expect(page()).toContain('No active bearer tokens');
  expect(document.activeElement === document.querySelector('input[name=sender]')).toBe(true);
});

test.each([
  ['returns focus to the client name', false],
  ['keeps focus on another control', true],
] as const)('revoking with a held response %s', async (_title, moved) => {
  const app = fakes();
  app.capabilities.tokens = [{ id: 'tok_laptop', sender: 'laptop', submit: false }];
  const pending = Promise.withResolvers<CodingAgentTokenResult>();
  app.ports.api.codingAgentToken = () => pending.promise;
  await render(app, 'Access to this server');
  await click('Revoke token for laptop (tok_laptop)');
  await click('Confirm revocation for laptop (tok_laptop)');
  expect(page()).toContain('Saving…');
  expect(control('Create token').closest('fieldset')?.disabled).toBe(true);
  const destination = moved ? control('Agents') : document.querySelector('input[name=sender]');
  if (moved && destination instanceof HTMLElement) destination.focus();
  await act(async () => {
    pending.resolve({ settings: { ...app.capabilities, tokens: [] } });
    await pending.promise;
  });
  expect(page()).toContain('Token revoked');
  expect(document.activeElement === destination).toBe(true);
});

test('the signed-in browser lists access without local write controls', async () => {
  const app = fakes();
  app.ports.api.clientAccess = () =>
    Promise.resolve({
      authMode: 'oidc',
      editable: false,
      issued: [{ id: 'tok_local', sender: 'laptop', submit: true }],
      configuredId: 'tok_configured',
      oauth: [{ id: 'remote', name: 'Connector', submit: false }],
    });
  await render(app, 'Access to this server');
  for (const text of [
    'OpenID Connect',
    'tok_local',
    'tok_configured',
    'oauth:remote',
    'Connector',
    'ovh token',
  ])
    expect(page()).toContain(text);
  expect(page()).not.toContain('Create token');
  expect(page()).not.toContain('Replace token');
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

test('a running session is added, gets its token on its page and says when it takes work', async () => {
  const app = fakes();
  const entry = { name: 'desk', detected: true, runner: true, handWork: false } as const;
  const claude = { name: 'claude', detected: true, runner: true, handWork: false } as const;
  app.capabilities.agents = [claude, { ...entry, sender: 'desk' }];
  await render(app, 'Agents');
  expect(page()).toContain('Hand tasks to a session that is already running.');
  await click('Add agent Running session');
  expect(changes(app)).toEqual([{ agents: { desk: true } }]);

  app.capabilities = {
    ...app.capabilities,
    agents: [claude, { ...entry, sender: 'desk', configured: 'unlock' }],
  };
  // Any saved change reads the settings again.
  await click('Add agent Claude Code');
  expect(page()).toContain('A running session takes its tasks');
  await openAgent('Running session');
  expect(page()).toContain('only at its next input');
  expect(page()).toContain('/ovh-sessions:ovh-take');
  expect(page()).not.toContain('Apply the saved settings to choose a model.');
  await click('Create token');
  expect(app.log).toContain('token {"action":"create","sender":"desk","submit":false}');
  expect(page()).toContain('fixture-token');
  expect(page()).toContain('claude plugin install ovh@open-voice-harness');
  expect(page()).toContain('claude plugin install ovh-sessions@open-voice-harness');
  expect(page()).toContain('codex plugin add ovh-sessions@open-voice-harness');
  expect(page()).toContain('$ovh-sessions:ovh-take');
  await click('Close token details');
  expect(page()).not.toContain('fixture-token');
});

test('the token of a running session is replaced or revoked, and a refusal is shown', async () => {
  const app = fakes();
  app.capabilities.agents = [
    { name: 'desk', detected: true, runner: true, handWork: false, configured: 'profile' },
  ];
  app.capabilities.tokens = [{ id: 'tok_one', sender: 'desk', submit: false }];
  await render(app, 'Agents');
  await openAgent('Running session');
  expect(page()).toContain('connects with the token “desk”');
  await click('Replace token for desk (tok_one)');
  await click('Confirm replace token for desk (tok_one)');
  expect(app.log).toContain('token {"action":"rotate","id":"tok_one"}');
  expect(page()).toContain('fixture-token');
  app.fail.add('token {"action":"revoke","id":"tok_one"}');
  await click('Revoke token for desk (tok_one)');
  await click('Confirm revocation for desk (tok_one)');
  expect(page()).toContain('Could not save the token. Try again.');

  app.capabilities = {
    ...app.capabilities,
    tokens: [...app.capabilities.tokens, { id: 'tok_two', sender: 'desk', submit: false }],
  };
  app.fail.clear();
  await click('Revoke token for desk (tok_one)');
  await click('Confirm revocation for desk (tok_one)');
  expect(page()).toContain('2 tokens are named “desk”. Revoke all but one.');
});

test('a running session with an open task says why it stays and how to end it', async () => {
  const app = fakes();
  const reason = 'You can’t remove this yet: the task “Check the build” still waits or runs here.';
  app.capabilities.agents = [
    {
      name: 'desk',
      detected: true,
      runner: true,
      handWork: false,
      configured: 'unlock',
      removalBlocked: reason,
    },
  ];
  await render(app, 'Agents');
  await openAgent('Running session');
  expect(page()).toContain(reason);
  expect(control('Remove agent Running session').getAttribute('aria-disabled')).toBe('true');
  await click('Remove agent Running session');
  expect(changes(app)).toEqual([]);
});
