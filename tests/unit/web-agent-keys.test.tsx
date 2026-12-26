import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { fakes, type Fakes } from './web-fakes';
import { ApiError } from '../../apps/web/platform/api';
import type { AgentModelEntry, ProviderCredential } from '@ovh/core/contracts';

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
  for (let i = 0; i < 4; i++) await act(() => Bun.sleep(1));
}
async function fire(node: Element, event?: Event) {
  await act(async () => {
    if (event) node.dispatchEvent(event);
    else (node as HTMLElement).click();
    await Promise.resolve();
  });
  await settle();
}
const page = () => document.body.textContent;
const find = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a, input, [role=menuitem]')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === name,
  );
function control(name: string): HTMLElement {
  const found = find(name);
  if (!found) throw new Error(`No control named ${name}: ${page()}`);
  return found;
}
const click = (name: string) => fire(control(name));
const openAgent = (label: string) =>
  fire(
    [...document.querySelectorAll('li > button')].find(
      (node) => node.querySelector('span span')?.textContent === label,
    )!,
  );
/** Fills the fields of the open form by their names and sends it. */
async function submit(fields: Record<string, string>) {
  const form = document.querySelector('input[name=value]')!.closest('form')!;
  for (const [name, value] of Object.entries(fields))
    form.querySelector<HTMLInputElement>(`input[name=${name}]`)!.value = value;
  await fire(form, new Event('submit', { bubbles: true, cancelable: true }));
}

const key = (
  more: { [K in keyof ProviderCredential]?: ProviderCredential[K] | undefined } = {},
): ProviderCredential => ({
  reference: 'agent.pi.OPENROUTER_API_KEY',
  provider: 'pi',
  use: 'Agent key',
  slot: 'OPENROUTER_API_KEY',
  agent: 'pi',
  source: 'file',
  status: 'missing',
  optional: true,
  shared: [],
  writable: true,
  removable: false,
  separateKey: false,
  catalogCheck: false,
  writeTarget: 'target',
  ...(more as Partial<ProviderCredential>),
});
const stored = { status: 'unverified', optional: false, removable: true } as const;

async function open(
  quirk: AgentModelEntry['quirk'],
  keys: () => ProviderCredential[],
  custom = false,
) {
  const app = fakes();
  app.agentModels = [{ name: 'pi', kind: 'choice', preference: {}, ...(quirk ? { quirk } : {}) }];
  app.capabilities.agents = [
    { name: 'pi', detected: true, runner: true, handWork: false, configured: 'unlock' },
  ];
  app.capabilities.otherAgents = [];
  app.ports.api.secrets = () =>
    Promise.resolve({ keys: [], providers: keys(), ...(custom ? { customVariables: true } : {}) });
  await render(app);
  return app;
}
async function settings(app: Fakes, pageName: string) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  await fire(control('Settings'), new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await click('Voice and preferences');
  await click(pageName);
}
async function render(app: Fakes) {
  await settings(app, 'Agents');
  await openAgent('Pi');
}

test('a key is saved, shown as set and removed after a confirmation', async () => {
  let row = key();
  const app = await open('never-asks', () => [row]);
  const saves: unknown[] = [];
  app.ports.api.saveSecret = (...args) => {
    saves.push(args);
    row = key(stored);
    return Promise.resolve();
  };
  const removals: string[] = [];
  app.ports.api.removeSecret = (reference) => {
    removals.push(reference);
    row = key();
    return Promise.resolve({ keys: [] });
  };
  expect(page()).toContain('Not set');
  expect(page()).toContain('A sign-in stored in the agent wins over this key.');
  expect(control('Remove key OPENROUTER_API_KEY').hasAttribute('disabled')).toBe(true);
  await click('Set key OPENROUTER_API_KEY');
  await submit({ value: 'synthetic' });
  expect(saves).toEqual([['agent.pi.OPENROUTER_API_KEY', 'synthetic', 'target', false]]);
  expect(page()).toContain('OPENROUTER_API_KEY saved.');
  expect(document.querySelector('input[name=value]')).toBeNull();
  expect(page()).not.toContain('synthetic');
  await click('Remove key OPENROUTER_API_KEY');
  await click('Cancel');
  expect(removals).toEqual([]);
  await click('Remove key OPENROUTER_API_KEY');
  await click('Remove key');
  expect(removals).toEqual(['agent.pi.OPENROUTER_API_KEY']);
  expect(page()).toContain('OPENROUTER_API_KEY removed.');
  expect(page()).toContain('Not set');
});

test('a refused save says why and keeps the field, and a second press closes it', async () => {
  const app = await open(undefined, () => [key(stored)]);
  app.ports.api.saveSecret = () => Promise.reject(new ApiError(429));
  await click('Change key OPENROUTER_API_KEY');
  await submit({ value: 'synthetic' });
  expect(page()).toContain('Too many attempts. Try again in one minute.');
  app.ports.api.saveSecret = () => Promise.reject(new Error('offline'));
  await submit({ value: 'synthetic' });
  expect(page()).toContain('That did not work.');
  await click('Change key OPENROUTER_API_KEY');
  expect(document.querySelector('input[name=value]')).toBeNull();
});

test('a key that others read too says so before it is replaced', async () => {
  await open(undefined, () => [
    key({ ...stored, shared: ['live', 'agent.codex.K', 'gone'] }),
    key({ reference: 'live', agent: undefined, provider: 'Voice provider', use: 'Voice' }),
    key({ reference: 'agent.codex.K', agent: 'codex', slot: 'K' }),
  ]);
  expect(page()).not.toContain('Saving also replaces');
  await click('Change key OPENROUTER_API_KEY');
  expect(page()).toContain('Saving also replaces the key for Voice provider (Voice), Codex, gone.');
});

test('every state of a key has its own words, and a missing one says that tasks fail', async () => {
  await open('changes-own-default', () => [
    key({ optional: false }),
    key({
      reference: 'b',
      slot: 'SERVER_KEY',
      source: 'env',
      status: 'unverified',
      writable: false,
    }),
    key({ reference: 'c', slot: 'LOCKED_KEY', status: 'unreadable' }),
  ]);
  for (const text of ['Missing', 'Set on the server', 'Source unreadable'])
    expect(page()).toContain(text);
  expect(page()).toContain('Tasks for this agent fail until every missing key is set.');
  expect(page()).not.toContain('free models');
  expect(control('Change key SERVER_KEY').hasAttribute('disabled')).toBe(true);
  expect(control('Set key LOCKED_KEY').hasAttribute('disabled')).toBe(false);
});

test('an agent without any configured key says what runs without one', async () => {
  await open('changes-own-default', () => [key()]);
  expect(page()).toContain('tasks run on OpenCode’s own free models.');
});

test('only the operator at the server can name another variable', async () => {
  await open(undefined, () => []);
  expect(find('Other variable')).toBeUndefined();
  expect(document.querySelector('h4')).toBeNull();
});

test('another variable is saved under its own name', async () => {
  const app = await open(undefined, () => [], true);
  const saves: unknown[] = [];
  app.ports.api.saveSecret = (...args) => {
    saves.push(args);
    return Promise.resolve();
  };
  await click('Other variable');
  await submit({ variable: 'MY_KEY', value: 'synthetic' });
  expect(saves).toEqual([['agent.pi.MY_KEY', 'synthetic', '', false]]);
  expect(page()).toContain('MY_KEY saved.');
});

test('keys that cannot be read offer another try, and a refused browser is told so', async () => {
  const app = fakes();
  app.agentModels = [{ name: 'pi', kind: 'choice', preference: {} }];
  app.capabilities.agents = [
    { name: 'pi', detected: true, runner: true, handWork: false, configured: 'unlock' },
  ];
  app.capabilities.otherAgents = [];
  app.ports.api.secrets = () => Promise.reject(new Error('offline'));
  await render(app);
  await act(() => Bun.sleep(1100));
  await settle();
  expect(page()).toContain('Couldn’t load the keys.');
  app.capabilities.otherAgents = [];
  app.ports.api.secrets = () => Promise.resolve({ keys: [], providers: [key()] });
  await click('Try again');
  expect(page()).toContain('Not set');
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  app.capabilities.otherAgents = [];
  app.ports.api.secrets = () => Promise.reject(new ApiError(403));
  await render(app);
  await act(() => Bun.sleep(1100));
  await settle();
  expect(page()).toContain('Sign in, or open Settings at the server, to set keys.');
});

test('the keys page lists configured agent keys and leaves mere suggestions out', async () => {
  const app = fakes();
  app.capabilities.otherAgents = [];
  app.ports.api.secrets = () =>
    Promise.resolve({
      keys: [],
      providers: [key(stored), key({ reference: 'other', slot: 'UNUSED_KEY' })],
    });
  await settings(app, 'API keys');
  expect(page()).toContain('Pi (Agent key, OPENROUTER_API_KEY)');
  expect(page()).not.toContain('UNUSED_KEY');
  expect(page()).not.toContain('This integration has no model list check.');
});
