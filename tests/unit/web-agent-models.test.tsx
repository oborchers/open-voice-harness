import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { fakes, type Fakes } from './web-fakes';
import { ApiError } from '../../apps/web/platform/api';
import type { AgentModelEntry, AgentOptions } from '@ovh/core/contracts';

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
const press = (node: Element, key: string) =>
  fire(node, new KeyboardEvent('keydown', { key, bubbles: true }));
const page = () => document.body.textContent;
function control(name: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>('button, a, input, select, [role=menuitem]'),
  ].find((node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === name);
  if (!found) throw new Error(`No control named ${name}: ${page()}`);
  return found;
}
const click = (name: string) => fire(control(name));
const rows = () =>
  [...document.querySelectorAll('li > button')].map((node) =>
    [...node.querySelectorAll('span span')].map((part) => part.textContent),
  );
const open = (label: string) =>
  fire(
    [...document.querySelectorAll('li > button')].find(
      (node) => node.querySelector('span span')?.textContent === label,
    )!,
  );
const modelField = () =>
  document.querySelector<HTMLButtonElement>('button[aria-expanded][data-value]')!;
const thinking = () => document.querySelector<HTMLButtonElement>('[aria-label="Thinking"]')!;
const listed = () =>
  [...document.querySelectorAll('[role=option]')].map((node) => node.textContent);
const saves = (app: Fakes) =>
  app.log
    .filter((line) => line.startsWith('save model '))
    .map((line) => JSON.parse(line.slice(11)) as unknown);
const reads = (app: Fakes) => app.log.filter((line) => line.startsWith('agent options '));

async function render(app: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  await press(control('Settings'), 'Enter');
  await click('Voice and preferences');
  await click('Agents');
}

const agent = (name: string, more: Partial<AgentModelEntry> = {}): AgentModelEntry => ({
  name,
  kind: 'choice',
  preference: {},
  ...more,
});
const offered = (models: string[], efforts: string[] = []): AgentOptions => ({
  status: 'listed',
  models: models.map((value) => ({ value, name: `Model ${value}` })),
  efforts: efforts.map((value) => ({ value, name: value })),
});
function setup(...entries: AgentModelEntry[]): Fakes {
  const app = fakes();
  app.agentModels = entries;
  app.capabilities.agents = entries.map(({ name }) => ({
    name: name as 'claude',
    detected: true,
    runner: true,
    handWork: false,
    configured: 'unlock' as const,
  }));
  return app;
}

test('options are read only for the agent whose page is open', async () => {
  const app = setup(
    agent('claude', { preference: { model: 'a', modelName: 'Model a', effort: 'high' } }),
    agent('codex'),
    agent('helper', { kind: 'fixed', fixedModel: 'gpt-fixed' }),
    agent('relay', { kind: 'none' }),
  );
  app.agentOptions = () => Promise.resolve(offered(['a', 'b'], ['low', 'high']));
  await render(app);
  expect(rows()).toEqual([
    ['Claude Code', 'Model a · High'],
    ['Codex', 'Default model'],
    ['helper', 'gpt-fixed'],
    ['relay', 'No model choice'],
  ]);
  expect(reads(app)).toEqual([]);
  await open('helper');
  expect(page()).toContain('Runs gpt-fixed. The model is set in the configuration.');
  await click('All agents');
  await open('relay');
  expect(page()).toContain('This agent offers no choice of model or thinking.');
  expect(reads(app)).toEqual([]);
  await click('All agents');
  await open('Claude Code');
  expect(reads(app)).toEqual(['agent options {"agent":"claude","model":"a"}']);
  expect(modelField().textContent).toBe('Model a');
  expect(thinking().textContent).toBe('High');
  expect(document.querySelector('details summary')?.textContent).toBe('Advanced');
  expect(page()).not.toContain('no longer offered');
});

test('a model is searched and saved, and a level it lacks goes back to the default', async () => {
  const app = setup(
    agent('pi', { quirk: 'never-asks', preference: { model: 'a', effort: 'high' } }),
  );
  app.agentOptions = ({ model }) =>
    Promise.resolve(offered(['a', 'b', 'other'], model === 'b' ? ['low'] : ['low', 'high']));
  await render(app);
  await open('Pi');
  expect(page()).toContain('This agent never asks for permission before it acts.');
  await fire(modelField());
  const search = control('Search models') as HTMLInputElement;
  expect(listed()).toEqual(['Agent default', 'Model a', 'Model b', 'Model other']);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      search,
      'mod b',
    );
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  expect(listed()).toEqual(['Model b']);
  await press(search, 'ArrowDown');
  await press(search, 'Enter');
  expect(saves(app)).toEqual([{ agent: 'pi', preference: { model: 'b', modelName: 'Model b' } }]);
  expect(thinking().textContent).toBe('Agent default');
  await fire(modelField());
  await fire(document.querySelector('[role=option][data-value=a]')!);
  expect(saves(app).at(-1)).toEqual({
    agent: 'pi',
    preference: { model: 'a', modelName: 'Model a' },
  });
  await fire(modelField());
  await press(control('Search models'), 'Escape');
  expect(document.querySelector('[role=listbox]')).toBeNull();
  await fire(modelField());
  await fire(document.querySelector('[role=option]')!);
  expect(saves(app).at(-1)).toEqual({ agent: 'pi', preference: {} });
});

test('thinking is chosen on its own, and a refused save says why', async () => {
  const app = setup(agent('claude', { quirk: 'own-mode', preference: { effort: 'gone' } }));
  app.agentOptions = () => Promise.resolve(offered([], ['low']));
  await render(app);
  await open('Claude Code');
  expect(page()).toContain('This agent lists no models.');
  expect(page()).toContain('This thinking level is no longer offered.');
  expect(page()).toContain('asks for permission only if its own settings say so');
  const choose = async (label: string) => {
    await press(thinking(), 'Enter');
    await press(
      [...document.querySelectorAll('[role=option]')].find((node) => node.textContent === label)!,
      'Enter',
    );
  };
  await choose('Low');
  expect(saves(app).at(-1)).toEqual({ agent: 'claude', preference: { effort: 'low' } });
  await choose('Agent default');
  expect(saves(app).at(-1)).toEqual({ agent: 'claude', preference: {} });
  app.ports.api.saveAgentModel = () => Promise.reject(new ApiError(409, 'Not for this agent.'));
  await choose('Low');
  expect(page()).toContain('Not for this agent.');
  app.ports.api.saveAgentModel = () => Promise.reject(new Error('offline'));
  await choose('Low');
  expect(page()).toContain('Could not save. Check that OVH is running and try again.');
});

test('the search moves by keyboard and says when nothing matches', async () => {
  const app = setup(agent('claude', { preference: { model: 'a', effort: 'low' } }));
  app.agentOptions = () => Promise.resolve(offered(['a', 'b'], ['low']));
  await render(app);
  await open('Claude Code');
  await fire(modelField());
  const search = control('Search models') as HTMLInputElement;
  await press(search, 'ArrowDown');
  await press(search, 'ArrowDown');
  await press(search, 'ArrowUp');
  await press(search, 'a');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'zzz');
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
  expect(page()).toContain('No model matches.');
  await press(search, 'Enter');
  await fire(modelField());
  expect(document.querySelector('[role=listbox]')).toBeNull();
  await fire(modelField());
  await fire(document.querySelector('[role=option][data-value=a]')!);
  expect(saves(app)).toEqual([]);
  app.ports.api.saveAgentModel = () => new Promise(() => {});
  await fire(modelField());
  await fire(document.querySelector('[role=option][data-value=b]')!);
  await fire(modelField());
  expect(modelField().getAttribute('aria-disabled')).toBe('true');
  expect(document.querySelector('[role=listbox]')).toBeNull();
});

test('a level that the new model has comes back once its list is read', async () => {
  const app = setup(agent('pi', { preference: { model: 'a', effort: 'high' } }));
  const slow = Promise.withResolvers<AgentOptions>();
  app.agentOptions = ({ model }) =>
    model === 'b' ? slow.promise : Promise.resolve(offered(['a', 'b'], ['high']));
  await render(app);
  await open('Pi');
  await fire(modelField());
  await fire(document.querySelector('[role=option][data-value=b]')!);
  // While the list loads, the saved choice holds no level that the model might lack.
  expect(saves(app)).toEqual([{ agent: 'pi', preference: { model: 'b', modelName: 'Model b' } }]);
  await act(async () => {
    slow.resolve(offered(['a', 'b'], ['high']));
    await slow.promise;
  });
  await settle();
  expect(saves(app).at(-1)).toEqual({
    agent: 'pi',
    preference: { model: 'b', modelName: 'Model b', effort: 'high' },
  });
});

test('saved choices that cannot be read offer another try', async () => {
  const app = setup(agent('claude'));
  app.ports.api.agentModels = () => Promise.reject(new Error('offline'));
  await render(app);
  await open('Claude Code');
  await act(() => Bun.sleep(1100));
  await settle();
  app.ports.api.agentModels = () => Promise.resolve({ agents: app.agentModels });
  await click('Try again');
  expect(modelField().textContent).toBe('Agent default');
});

test('a failed or slow read keeps the saved choice, and leaving the page abandons it', async () => {
  const app = setup(agent('claude', { preference: { model: 'gone', modelName: 'Old model' } }));
  const slow = Promise.withResolvers<AgentOptions>();
  let abandoned: AbortSignal | undefined;
  app.agentOptions = (_input, signal) => {
    abandoned = signal;
    return slow.promise;
  };
  await render(app);
  await open('Claude Code');
  expect(modelField().textContent).toBe('Old model');
  expect(modelField().getAttribute('aria-busy')).toBe('true');
  expect(page()).toContain('Loading models…');
  await click('All agents');
  expect(abandoned?.aborted).toBe(true);
  app.agentOptions = () => Promise.resolve({ status: 'failed', models: [], efforts: [] });
  await open('Claude Code');
  expect(modelField().textContent).toBe('Old model');
  expect(page()).toContain('Couldn’t load the model list. Your current choice stays in effect.');
  app.agentOptions = () => Promise.resolve(offered(['a']));
  await click('Try again');
  expect(page()).toContain('This model is no longer offered.');
  expect(modelField().textContent).toBe('Old model');
});

test('a browser that may only read the server can still choose a model', async () => {
  const app = setup(agent('claude'));
  app.ports.api.capabilities = () => Promise.reject(new ApiError(403, 'Local operator required'));
  app.agentOptions = () => Promise.resolve(offered(['a']));
  await render(app);
  await open('Claude Code');
  expect(document.querySelector('details')).toBeNull();
  await fire(modelField());
  await fire(document.querySelector('[role=option][data-value=a]')!);
  expect(saves(app)).toEqual([
    { agent: 'claude', preference: { model: 'a', modelName: 'Model a' } },
  ]);
});
