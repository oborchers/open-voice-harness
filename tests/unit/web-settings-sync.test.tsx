import { afterAll, afterEach, expect, test } from 'bun:test';
import type {
  CallLimits,
  Event as ServerEvent,
  LiveSettings,
  SessionId,
} from '@ovh/core/contracts';
import { conversationPath } from '../../apps/web/platform/paths';
import { registerDom, unregisterDom } from './web-dom';
import { conversationId, fakes, session, snapshot } from './web-fakes';
import type { Fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');
let unmount = () => {};
afterEach(async () => {
  await act(() => {
    unmount();
    return Promise.resolve();
  });
  document.body.innerHTML = '';
});

async function settle() {
  for (let turn = 0; turn < 6; turn++)
    await act(() => new Promise<void>((done) => setTimeout(done, 0)));
}

/** What the server holds. Browser A writes it; the open page of browser B reads it. */
async function server() {
  const base = fakes().ports.api;
  const limit = (seconds: number, origin: string) => ({
    seconds,
    inheritedSeconds: 600,
    origin,
  });
  return {
    mode: 'ask' as 'ask' | 'auto',
    limits: {
      safetyCloseAfterSeconds: limit(600, 'defaults'),
      maxCallSeconds: limit(600, 'defaults'),
      scope: 'folder-profile',
      applies: 'next-call',
    } as CallLimits,
    sounds: await base.earconSettings(),
    live: {
      selected: 'fake',
      selectedOrigin: 'defaults',
      applies: 'next-call',
      adapters: [
        {
          descriptor: {
            id: 'fake',
            label: 'Offline test adapter',
            status: 'stable',
            configVersion: 1,
            settings: [
              {
                key: 'voice',
                label: 'Voice',
                kind: 'choice',
                applies: 'next-call',
                options: [
                  { value: 'nuri', label: 'Nuri' },
                  { value: 'juni', label: 'Juni' },
                ],
              },
              { key: 'betweenCallMessagesSpoken', label: 'Read notices', kind: 'boolean' },
            ],
          },
          values: { voice: 'nuri' },
          defaults: { voice: 'nuri' },
          overrides: {},
          origins: { voice: 'defaults' },
          issues: [],
          selectable: true,
        },
      ],
    } as unknown as LiveSettings,
    text: 'text-first',
  };
}
type Server = Awaited<ReturnType<typeof server>>;

/** Browser B shows the second conversation; changes are announced under the first one. */
async function browser(state: Server, path: string) {
  const app = fakes();
  const { api } = app.ports;
  api.approvalMode = () => Promise.resolve(state.mode);
  api.callLimits = () => Promise.resolve(structuredClone(state.limits));
  api.earconSettings = () => Promise.resolve(structuredClone(state.sounds));
  api.liveSettings = () => Promise.resolve(structuredClone(state.live));
  api.conversationTextModel = () =>
    Promise.resolve({ model: state.text, defaultModel: 'text-first', selectable: true });
  const root = document.body.appendChild(document.createElement('div'));
  root.id = 'root';
  app.env.route.go(path);
  await act(() => {
    const mounted = mountApp(document, app.ports);
    unmount = () => mounted.unmount();
    return Promise.resolve();
  });
  await settle();
  await act(() => {
    app.events().snapshot(snapshot(1));
    return Promise.resolve();
  });
  await settle();
  return app;
}

let sequence = 100;
async function changedElsewhere(
  app: Fakes,
  type = 'config.changed',
  data: unknown = { fields: [] },
) {
  await act(() => {
    app.events().event({
      seq: sequence++,
      sessionId: session(1) as SessionId,
      type,
      at: '2026-12-21T12:00:00.000Z',
      source: 'runtime',
      refs: [],
      data,
    } as unknown as ServerEvent);
    return Promise.resolve();
  });
  await settle();
}

const text = () => document.body.textContent;
function control<T extends Element = HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`No ${selector}: ${text()}`);
  return node;
}
const labelled = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[role=switch],[role=radio]')].find(
    (node) =>
      node.getAttribute('aria-label') === label ||
      document.querySelector(`label[for="${node.id}"]`)?.textContent === label,
  );
  if (!found) throw new Error(`No control ${label}: ${text()}`);
  return found;
};
async function type(input: HTMLInputElement, value: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

test('an open approval page follows a mode saved in another browser', async () => {
  const state = await server();
  const app = await browser(state, '/settings/approvals');
  expect(labelled('Ask first (recommended)').getAttribute('aria-checked')).toBe('true');
  state.mode = 'auto';
  await changedElsewhere(app, 'approvals.mode_changed', { mode: 'auto' });
  expect(labelled('Approve automatically').getAttribute('aria-checked')).toBe('true');
  state.mode = 'ask';
  await changedElsewhere(app);
  expect(labelled('Ask first (recommended)').getAttribute('aria-checked')).toBe('true');
});

test('call limits follow another browser and keep the unsaved field', async () => {
  const state = await server();
  const app = await browser(state, '/settings/models');
  const fields = () =>
    [...document.querySelectorAll<HTMLInputElement>('form input[type=number]')] as [
      HTMLInputElement,
      HTMLInputElement,
    ];
  await type(fields()[0], '45');
  state.limits = {
    ...state.limits,
    safetyCloseAfterSeconds: { seconds: 90, inheritedSeconds: 600, origin: 'browser-settings' },
    maxCallSeconds: { seconds: 300, inheritedSeconds: 600, origin: 'browser-settings' },
  };
  await changedElsewhere(app);
  expect(fields()[0].value).toBe('45');
  expect(fields()[1].value).toBe('300');
  expect(text()).toContain('Next call: 300 s');
});

test('provider settings and sounds follow another browser', async () => {
  const state = await server();
  const app = await browser(state, '/settings/voice');
  // The voice field is a button that opens its own list.
  const voice = () => control('button[aria-describedby$="-value"][data-value]').dataset['value'];
  expect(voice()).toBe('nuri');
  expect(labelled('Play sounds during calls').getAttribute('aria-checked')).toBe('true');
  state.live.adapters[0]!.values['voice'] = 'juni';
  state.sounds = { ...state.sounds, values: { ...state.sounds.values, enabled: false } };
  await changedElsewhere(app);
  expect(voice()).toBe('juni');
  expect(labelled('Play sounds during calls').getAttribute('aria-checked')).toBe('false');
});

test('the working sound switch and the text choice of the open conversation follow', async () => {
  const state = await server();
  const app = await browser(state, conversationPath(conversationId(2)));
  const button = () => control('[aria-label="Model and reasoning"]');
  expect(button().textContent).toContain('text-first');
  await act(() => {
    button().click();
    return Promise.resolve();
  });
  await settle();
  await act(() => {
    document.querySelector<HTMLElement>('[aria-label="Show call settings"]')?.click();
    return Promise.resolve();
  });
  await settle();
  expect(labelled('Working sound').getAttribute('aria-checked')).toBe('true');
  state.sounds = {
    ...state.sounds,
    values: { enabled: true, assets: { ...state.sounds.values.assets, working: 'off' } },
  };
  state.text = 'text-second';
  await changedElsewhere(app);
  expect(labelled('Working sound').getAttribute('aria-checked')).toBe('false');
  expect(button().textContent).toContain('text-second');
});

test('a save answered late does not hide a newer change of another browser', async () => {
  const state = await server();
  const app = await browser(state, '/settings/models');
  const field = () => document.querySelectorAll<HTMLInputElement>('form input[type=number]')[1]!;
  const limits = (seconds: number): CallLimits => ({
    ...state.limits,
    maxCallSeconds: { seconds, inheritedSeconds: 600, origin: 'browser-settings' },
  });
  const answer = Promise.withResolvers<CallLimits>();
  app.ports.api.saveCallLimits = () => answer.promise;
  await type(field(), '100');
  await act(() => {
    control<HTMLFormElement>('form[aria-labelledby="call-time-limits-heading"]').requestSubmit();
    return Promise.resolve();
  });
  // The server stored this save first and the other browser's change after it.
  state.limits = limits(200);
  await changedElsewhere(app);
  await act(() => {
    answer.resolve(limits(100));
    return Promise.resolve();
  });
  await settle();
  expect(field().value).toBe('200');
});

test('a reverted cost warning entry follows the next change', async () => {
  const state = await server();
  const app = await browser(state, '/settings/cost-warnings');
  const daily = () => control<HTMLInputElement>('form input[type=number]');
  await type(daily(), '5');
  await type(daily(), '');
  app.ports.api.costWarnings = () =>
    Promise.resolve({
      preferences: { timeZone: 'UTC', dailyUsd: 9 },
      preferencesAvailable: true,
      coverageSince: '2026-12-10T12:00:00.000Z',
      periods: [],
    });
  await act(() => {
    app.env.tick();
    return Promise.resolve();
  });
  await settle();
  expect(daily().value).toBe('9');
});

test('an open MCP connection follows in the fields nobody edited', async () => {
  const state = await server();
  const app = await browser(state, '/settings/approvals');
  let url = 'https://first.example.test/mcp';
  app.ports.api.mcpSettings = () =>
    Promise.resolve({
      configFiles: [],
      profileFile: 'profile.toml',
      configError: false,
      canManage: true,
      servers: [
        {
          name: 'fixture',
          sourcePath: 'settings',
          source: 'settings',
          transport: 'http',
          status: 'ok',
          selected: false,
          oauth: false,
          signedIn: false,
          editable: { server: 'fixture', url },
        },
      ],
    });
  await act(() => {
    app.env.route.go('/settings/mcp');
    return Promise.resolve();
  });
  await settle();
  await act(() => {
    control<HTMLButtonElement>('[aria-label="Edit fixture"]').click();
    return Promise.resolve();
  });
  await settle();
  const address = () => control<HTMLInputElement>('input[name=url]');
  expect(address().value).toBe(url);
  url = 'https://second.example.test/mcp';
  await changedElsewhere(app);
  expect(address().value).toBe(url);
});
