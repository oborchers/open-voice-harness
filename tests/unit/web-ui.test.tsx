import { gptDescriptor } from '../../packages/live/src/adapter-descriptors';
import { parseId } from '@ovh/core/contracts';
import type {
  AdapterSettingsValues,
  CallStatus,
  ConversationFolder,
  ConversationUsage,
  ConversationUsageGroup,
  CostWarningPreferences,
  CostWarnings,
  InstructionSettings,
  LiveAdapterDescriptor,
  LiveSettings,
  LiveSettingsInput,
  LiveSelectionStatus,
  ModelConnectionSettings,
  ModelRoleSettings,
  McpServerStatus,
  McpToolPermissions,
  McpToolReload,
  SkillSettings,
  SkillSourceSelection,
} from '@ovh/core/contracts';
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import {
  conversationId,
  entry,
  fakes,
  session,
  snapshot,
  permission,
  record,
  spoken,
  task,
} from './web-fakes';
import type { Fakes } from './web-fakes';
import { ApiError } from '../../apps/web/platform/api';
import { microphoneKey } from '../../apps/web/platform/microphones';
import { money, roundedMoney } from '../../apps/web/ui/usage-display';
import { settingSource } from '../../apps/web/ui/setting-source';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp, browserPorts } = await import('../../apps/web/ui/mount');
const { narrowQuery } = await import('../../apps/web/platform/browser');
const { fitVisualViewport } = await import('../../apps/web/platform/visual-viewport');
const { refuse } = await import('../../apps/web/ui/thread');
const { deviceEnvironment } = await import('../../apps/web/platform/device');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
  // An unsent draft is restored on the next start and would change which scope the icon shows.
  sessionStorage.clear();
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}
async function render(value: Fakes) {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
}
const all = () =>
  [...document.querySelectorAll<HTMLElement>('button, a, [role=menuitem], summary')].filter(
    (node) => !node.closest('[inert]'),
  );
const named = (name: string) =>
  all().find((node) => (node.getAttribute('aria-label') ?? node.textContent.trim()) === name);
function get(name: string): HTMLElement {
  const node = named(name);
  if (!node) throw new Error(`No control named ${name}: ${document.body.textContent}`);
  return node;
}
async function click(name: string) {
  await act(async () => {
    const node = get(name);
    if (node.getAttribute('role') === 'tab')
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    else node.click();
    await Promise.resolve();
  });
  await settle();
}
const page = () => document.body.textContent;
async function push(work: () => void) {
  await act(async () => {
    work();
    await Promise.resolve();
  });
  await settle();
}

/** Radix menus open from the keyboard in a DOM without pointer events. */
async function openMenu(trigger: HTMLElement) {
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}
const openOptions = (title: string) => openMenu(get(`Options for ${title}`));

const dock = () => document.querySelector('section[aria-label="Current call"]')!;
const dockAction = (name: string) =>
  [...dock().querySelectorAll('button')].find(
    (button) => (button.getAttribute('aria-label') ?? button.textContent.trim()) === name,
  );

test('the call layout fits the visual viewport with a keyboard and respects pinch zoom', () => {
  const element = document.createElement('div');
  const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const viewport = Object.assign(new EventTarget(), { height: 300, offsetTop: 40, scale: 1 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  try {
    let refits = 0;
    const stop = fitVisualViewport(element, () => refits++);
    expect(element.style.getPropertyValue('--visible-height')).toBe('300px');
    expect(element.style.getPropertyValue('--visible-top')).toBe('40px');
    viewport.offsetTop = 80;
    viewport.dispatchEvent(new Event('scroll'));
    expect(element.style.getPropertyValue('--visible-top')).toBe('80px');
    viewport.height = 270;
    viewport.dispatchEvent(new Event('resize'));
    expect(element.style.getPropertyValue('--visible-height')).toBe('270px');
    expect(refits).toBe(1);
    viewport.scale = 2;
    viewport.dispatchEvent(new Event('resize'));
    expect(element.style.getPropertyValue('--visible-height')).toBe('100dvh');
    // A reader at the end follows it when the keyboard shrinks the area; a reader above does not.
    viewport.scale = 1;
    const reader = document.createElement('div');
    reader.className = 'fade-top';
    element.append(reader);
    for (const [top, follows] of [
      [700, true],
      [100, false],
    ] as const) {
      Object.defineProperties(reader, {
        scrollHeight: { configurable: true, value: 1000 },
        clientHeight: { configurable: true, value: 300 },
      });
      reader.scrollTop = top;
      viewport.height = 200;
      viewport.dispatchEvent(new Event('resize'));
      expect(reader.scrollTop).toBe(follows ? 1000 : top);
    }
    stop();
    viewport.dispatchEvent(new Event('scroll'));
    expect(element.style.getPropertyValue('--visible-height')).toBe('');
  } finally {
    if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor);
    else Reflect.deleteProperty(window, 'visualViewport');
  }
});

test('call cost shows no amount that another agent bills', async () => {
  const app = fakes();
  app.ports.api.conversationUsage = () =>
    Promise.resolve({
      time: { durationMs: 12000, complete: true, active: false },
      costs: {
        coverageSince: '2026-12-15T12:00:00.000Z',
        currency: 'USD',
        complete: true,
        knownUsd: null,
        totals: [
          {
            source: 'future_source',
            payer: 'external',
            executionRoute: 'agent_managed',
            provider: 'Test provider',
            requests: 1,
            credits: 0,
            seconds: 0,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            measured: ['requests'],
            reportedUsd: 1.25,
            estimatedUsd: 0,
            pricedSamples: 1,
            missing: {},
          },
        ],
      },
    });
  await render(app);
  await click('Start conversation');
  await click('Usage');
  expect(document.querySelector('aside[aria-label="Call cost"]')?.textContent).toContain(
    'Unavailable',
  );
  // A cost that another agent bills never counts toward the total or the lines.
  expect(document.querySelector('[aria-label="Cost lines"]')).toBeNull();
  expect(page()).not.toContain('Billed separately');
});

const usageReading: ConversationUsage = {
  time: { durationMs: 12000, complete: true, active: false },
  costs: {
    currency: 'USD',
    coverageSince: '2026-12-15T12:00:00.000Z',
    knownUsd: 0.25,
    complete: true,
    totals: [],
  },
};

test('usage refresh waits for visibility, preserves the last reading on network failure, and clears it on denial', async () => {
  const app = fakes();
  let visible = false;
  let requests = 0;
  let resolve!: (value: ConversationUsage) => void;
  let next = () =>
    new Promise<ConversationUsage>((done) => {
      resolve = done;
    });
  app.env.pageVisible = () => visible;
  app.ports.api.conversationUsage = () => {
    requests++;
    return next();
  };
  await render(app);
  await click('Start conversation');
  await click('Usage');
  expect(page()).toContain('Loading call cost');
  expect(requests).toBe(0);
  visible = true;
  await push(app.env.tick);
  await push(app.env.tick);
  expect(requests).toBe(1);
  await push(() => resolve(usageReading));
  const total = () =>
    document.querySelector('[aria-label="Total cost"]')?.textContent?.replace(/\s/g, ' ');
  expect(total()).toBe('TotalUSD 0.25');

  next = () => Promise.reject(new Error('Network failed'));
  await push(app.env.tick);
  expect(page()).toContain('Last available reading');
  expect(total()).toBe('TotalUSD 0.25');

  next = () => Promise.reject(new ApiError(403));
  await push(app.env.tick);
  expect(page()).toContain('Call cost is unavailable');
  expect(total()).toBeUndefined();

  next = () => Promise.resolve(usageReading);
  await push(app.env.tick);
  expect(total()).toBe('TotalUSD 0.25');
  expect(page()).not.toContain('Last available reading');
});

const knownUsageGroup: ConversationUsageGroup = {
  source: 'voice',
  payer: 'operator',
  executionRoute: 'direct_model_api',
  model: 'test-model',
  transport: 'websocket',
  measured: ['requests', 'inputTokens'],
  requests: 2,
  credits: 0,
  seconds: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  reportedUsd: 0,
  estimatedUsd: 0.0000001,
  pricedSamples: 1,
  missing: {},
  priceVersion: '2026-12-15',
};

test('call cost shows the total and at most three lines, without gaps or details', async () => {
  const app = fakes();
  const priced = (
    source: ConversationUsageGroup['source'],
    usd: number,
  ): ConversationUsageGroup => ({
    ...knownUsageGroup,
    source,
    estimatedUsd: usd,
  });
  const external: ConversationUsageGroup = {
    ...knownUsageGroup,
    source: 'agent',
    payer: 'external',
    executionRoute: 'agent_managed',
    reportedUsd: 9,
  };
  const unpriced: ConversationUsageGroup = {
    ...knownUsageGroup,
    source: 'title',
    pricedSamples: 0,
    missing: { amount_unavailable: 2 },
  };
  app.ports.api.conversationUsage = () =>
    Promise.resolve({
      time: { durationMs: 42000, complete: false, active: true },
      costs: {
        ...usageReading.costs,
        knownUsd: 0.84,
        complete: false,
        totals: [
          external,
          unpriced,
          priced('voice', 0.5),
          priced('reasoning', 0.11),
          priced('text', 0.17),
          priced('tool', 0.06),
          priced('summary', 0),
          priced('builtin', 0),
        ],
      },
    });
  await render(app);
  await click('Start conversation');
  await click('Usage');
  expect(
    document.querySelector('[aria-label="Total cost"]')?.textContent?.replace(/\s/g, ' '),
  ).toBe('TotalUSD 0.84');
  const lines = [...document.querySelectorAll('[aria-label="Cost lines"] > *')].map((node) =>
    node.textContent?.replace(/\s/g, ' '),
  );
  expect(lines).toEqual(['VoiceUSD 0.61', 'TextUSD 0.17', 'Web searchUSD 0.06']);
  for (const detail of [
    'partial',
    'missing',
    'Price unavailable',
    'requests',
    'Billed',
    'recorded',
    'Direct cost',
  ])
    expect(page()).not.toContain(detail);

  app.ports.api.conversationUsage = () =>
    Promise.resolve({
      time: { durationMs: 0, complete: false, active: false },
      costs: { ...usageReading.costs, knownUsd: null, complete: false },
    });
  await push(app.env.tick);
  expect(document.querySelector('[aria-label="Total cost"]')?.textContent).toBe('Unavailable');
  expect(document.querySelector('[aria-label="Cost lines"]')).toBeNull();
});

test('a price below the smallest unit is shown as a bound, not as zero', () => {
  expect(money(0.0000001).replace(/\s/g, ' ')).toBe('< USD 0.000001');
  expect(money(0).replace(/\s/g, ' ')).toBe('USD 0.00');
});

test('call cost rounds to cents and shows the exact value on a tap', async () => {
  expect(roundedMoney(0.637576).replace(/\s/g, ' ')).toBe('USD 0.64');
  expect(roundedMoney(0.006597).replace(/\s/g, ' ')).toBe('USD 0.01');
  expect(roundedMoney(0.004).replace(/\s/g, ' ')).toBe('< USD 0.01');
  expect(roundedMoney(0.005).replace(/\s/g, ' ')).toBe('USD 0.01');
  expect(roundedMoney(0.0049).replace(/\s/g, ' ')).toBe('< USD 0.01');
  expect(roundedMoney(0).replace(/\s/g, ' ')).toBe('USD 0.00');
  const app = fakes();
  const priced = (
    source: ConversationUsageGroup['source'],
    usd: number,
  ): ConversationUsageGroup => ({
    ...knownUsageGroup,
    source,
    estimatedUsd: usd,
  });
  app.ports.api.conversationUsage = () =>
    Promise.resolve({
      time: { durationMs: 42000, complete: true, active: false },
      costs: {
        ...usageReading.costs,
        knownUsd: 0.637576,
        totals: [priced('voice', 0.630979), priced('text', 0.006597), priced('tool', 0.000004)],
      },
    });
  await render(app);
  await click('Start conversation');
  await click('Usage');
  const text = (selector: string) =>
    document.querySelector(selector)?.textContent?.replace(/\s/g, ' ');
  expect(text('[aria-label="Total cost"]')).toBe('TotalUSD 0.64');
  const lines = [...document.querySelectorAll('[aria-label="Cost lines"] > *')].map((node) =>
    node.textContent?.replace(/\s/g, ' '),
  );
  expect(lines).toEqual(['VoiceUSD 0.63', 'TextUSD 0.01', 'Web search< USD 0.01']);
  expect(page()).not.toContain('0.637576');
  const toggle = async (index: number) => {
    await act(async () => {
      document.querySelectorAll<HTMLElement>('aside button[aria-expanded]')[index]!.click();
      await Promise.resolve();
    });
    await settle();
  };
  await toggle(0);
  expect(text('[aria-label="Total cost"]')).toContain('USD 0.637576');
  await toggle(1);
  expect(page().replace(/\s/g, ' ')).toContain('USD 0.630979');
  await toggle(0);
  expect(page()).not.toContain('0.637576');
});

test('the call dock keeps microphone, sound, warnings and input with their owner', async () => {
  const app = fakes([narrowQuery]);
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'local',
    conversationId: conversationId(1),
    title: 'Release notes',
    state: 'ready',
    durationSeconds: 10,
  };
  await push(app.env.tick);
  expect(document.querySelector('dialog')).toBeNull();
  expect(named('Open call view')).toBeUndefined();
  await push(() => {
    app.playing(true);
    app.events().event(record(task()));
    app.events().event(record(permission()));
  });
  expect(dock().textContent).toContain('Assistant speaking');
  await push(() => dockAction('Mute microphone')!.click());
  expect(dock().textContent).toContain('Assistant speaking');
  // Only a screen reader is told; the key shows it.
  expect(dock().textContent).toContain('Microphone muted');
  expect(dock().querySelector('.call-dock-status')).toBeNull();
  await push(() => dockAction('Interrupt')!.click());
  await push(() => dockAction('Unmute microphone')!.click());
  await push(() => app.status('provider_expiring'));
  expect(page()).toContain('The voice provider is about to disconnect.');
  await push(() => app.status('idle_warning', 'active', 'Quiet call ending soon.'));
  expect(page()).toContain('Quiet call ending soon.');
  await click('Continue');
  expect(app.log.filter((line) => /^(mute|stop|finish|continue call)/.test(line))).toEqual([
    'mute true',
    'stop',
    'mute false',
    'continue call',
  ]);
  // The open requests wait in the task list, not in the dock.
  expect(dock().textContent).not.toContain('Fix the import test');
  await push(() => dockAction('End call')!.click());
  call = null;
  await push(app.env.tick);
  expect(dock()).toBeNull();
  expect(app.log.filter((line) => line === 'finish')).toHaveLength(1);
});

test('local hangup reconciles the dock without waiting for a terminal stream event', async () => {
  const app = fakes();
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'local-call',
    conversationId: conversationId(1),
    title: 'Import test',
    state: 'ready',
    durationSeconds: 30,
  };
  await push(app.env.tick);
  expect(dockAction('Mute microphone')).toBeDefined();
  // The audio link finishes, but the independent status stream has not caught up.
  // An older HTTP read must not restore the ended call after reconciliation.
  const older = Promise.withResolvers<CallStatus>();
  const ended = call;
  app.ports.api.callStatus = () => older.promise;
  await push(app.env.tick);
  const reconciled = Promise.withResolvers<CallStatus>();
  app.ports.api.callStatus = () => reconciled.promise;
  await click('End call');
  expect(dock()).toBeNull();
  expect(page()).not.toContain('Call ended in this browser.');
  await push(() => older.resolve({ call: ended }));
  expect(dock()).toBeNull();
  expect(page()).not.toContain('Call ended in this browser.');
  await push(() => reconciled.resolve({ call: null }));
  expect(dock() === null).toBe(true);
  expect(page()).not.toContain('Call ended in this browser.');
  expect(named('End call')).toBeUndefined();
  expect(named('Start call')).toBeDefined();
  expect(app.log.filter((line) => line === 'finish')).toHaveLength(1);
});

test('local hangup keeps a successor call reported by the server visible in settings', async () => {
  const app = fakes();
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'local-call',
    conversationId: conversationId(1),
    title: 'Import test',
    state: 'ready',
    durationSeconds: 30,
  };
  await push(app.env.tick);
  await push(() => app.env.route.go('/settings/api-keys'));
  call = { ...call, id: 'successor', device: 'iPad', durationSeconds: 0 };
  await click('End call');
  expect(page()).toContain('iPad');
  expect(page()).toContain('Call in progress');
  expect(named('End call')).toBeDefined();
  const targets: string[] = [];
  app.ports.api.endDisplayedCall = (id) => {
    targets.push(id);
    call = null;
    return Promise.resolve({ ended: true });
  };
  await click('End call');
  expect(targets).toEqual(['successor']);
  expect(named('End call')).toBeUndefined();
  expect(app.log.filter((line) => line === 'finish')).toHaveLength(1);
});

test('status updates and live phase changes keep the current voice visible while a read is pending', async () => {
  const app = fakes();
  voiceSettings(app);
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'local-call',
    conversationId: conversationId(1),
    title: 'Import test',
    state: 'ready',
    durationSeconds: 30,
    voice: { adapter: 'gpt-live', model: 'gpt-live-1.1', transport: 'webrtc' },
  };
  await push(app.env.tick);
  await push(() => app.env.route.go('/settings/models'));
  const pending = Promise.withResolvers<CallStatus>();
  app.ports.api.callStatus = () => pending.promise;
  const currentVoice = () => document.querySelector('#current-voice-heading')?.textContent;
  expect(currentVoice()).toBe('Current call');
  await push(() => app.events().event({ ...record({}), type: 'config.changed', seq: 100 }));
  expect(currentVoice()).toBe('Current call');
  expect(named('End call')).toBeDefined();
  for (const phase of ['reconnecting', 'active', 'standby', 'waking', 'active'] as const) {
    await push(() => app.status(phase, phase));
    expect(currentVoice()).toBe('Current call');
    expect(named('End call')).toBeDefined();
  }
  await push(() => pending.resolve({ call }));
  expect(currentVoice()).toBe('Current call');
});

test('local hangup keeps server uncertainty separate and preserves a different call', async () => {
  const app = fakes();
  let offline = false;
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () =>
    offline ? Promise.reject(new Error('Offline')) : Promise.resolve({ call });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'local-call',
    conversationId: conversationId(1),
    title: 'Import test',
    state: 'ready',
    durationSeconds: 30,
  };
  await push(app.env.tick);
  offline = true;
  await click('End call');
  expect(page()).toContain('Call ended in this browser. Server status unavailable.');
  expect(page()).not.toContain('Elsewhere');
  expect(named('End call')).toBeUndefined();
  expect(named('Start call')).toBeDefined();
  await click('Try again');
  expect(page()).toContain('Server status unavailable.');
  // A successful read of the same ID is not proof of server-side completion.
  offline = false;
  await click('Try again');
  expect(page()).toContain('Call in progress');
  expect(page()).not.toContain('Call ended in this browser.');
  expect(dockAction('End call')!.disabled).toBe(false);
  await push(() => app.env.route.go('/settings/api-keys'));
  expect(page()).toContain('Call in progress');
  const ended: string[] = [];
  app.ports.api.endDisplayedCall = (id) => {
    ended.push(id);
    return Promise.resolve({ ended: false });
  };
  await click('End call');
  expect(ended).toEqual(['local-call']);
  expect(app.log.filter((line) => line === 'finish')).toHaveLength(1);
  call = { ...call, id: 'other-call', device: 'iPad' };
  await push(app.env.tick);
  expect(page()).toContain('iPad');
  expect(page()).toContain('Call in progress');
  expect(page()).not.toContain('Call ended in this browser.');
  expect(named('End call')).toBeDefined();
});

test('the dock of a call elsewhere keeps its target while an end request is uncertain', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  let offline = false;
  let call: CallStatus['call'] = {
    id: 'original',
    conversationId: conversationId(2),
    title: 'Sample call',
    device: 'iPhone',
    state: 'disconnected',
    durationSeconds: 15,
  };
  app.ports.api.callStatus = () =>
    offline ? Promise.reject(new Error('Offline')) : Promise.resolve({ call });
  const end = Promise.withResolvers<{ ended: boolean }>();
  const targets: string[] = [];
  app.ports.api.endDisplayedCall = (id) => {
    targets.push(id);
    return end.promise;
  };
  await render(app);
  expect(dock().textContent).toContain('Call connection lost');
  expect(dock().textContent).toContain('iPhone');
  expect((dockAction('Mute microphone') as HTMLButtonElement).disabled).toBe(true);
  expect((dockAction('Turn sound off') as HTMLButtonElement).disabled).toBe(true);
  offline = true;
  await push(app.env.tick);
  expect(dock().textContent).toContain('Call status unavailable');
  expect(dockAction('End call')!.disabled).toBe(true);
  offline = false;
  await push(app.env.tick);
  await push(() => dockAction('End call')!.click());
  expect(dock().textContent).toContain('Ending call');
  await push(() => end.reject(new Error('Lost response')));
  expect(dock().textContent).toContain('Could not confirm that the call ended.');
  expect(dockAction('End call')!.disabled).toBe(false);
  call = { ...call, id: 'successor', title: 'Successor call' };
  await push(app.env.tick);
  // The warning belongs to the call it was raised for.
  expect(dock().textContent).not.toContain('Could not confirm that the call ended.');
  expect(targets).toEqual(['original']);
  expect(app.log).not.toContain('finish');
});

test('a hidden workspace refreshes on return and keeps an uncertain hangup visible', async () => {
  const app = fakes();
  let visible = false;
  let online = true;
  let refuseEnd = true;
  let reads = 0;
  let call: CallStatus['call'] = {
    id: 'displayed-call',
    conversationId: conversationId(2),
    title: 'Release notes',
    state: 'disconnected',
    durationSeconds: 54,
  };
  app.env.pageVisible = () => visible;
  app.ports.api.callStatus = () => {
    reads++;
    if (!online) return Promise.reject(new Error('Offline'));
    return Promise.resolve({ call });
  };
  const ended: string[] = [];
  app.ports.api.endDisplayedCall = (id) => {
    ended.push(id);
    if (refuseEnd) return Promise.reject(new Error('Could not confirm'));
    call = null;
    return Promise.resolve({ ended: true });
  };
  await render(app);
  await push(app.env.tick);
  expect(reads).toBe(0);
  visible = true;
  await push(app.env.refreshPage);
  expect(page()).toContain('Call connection lost');
  expect(page()).toContain('0:54');
  expect((get('Start conversation') as HTMLButtonElement).disabled).toBe(true);
  online = false;
  await push(app.env.refreshPage);
  expect(page()).toContain('Call status unavailable');
  expect((get('End call') as HTMLButtonElement).disabled).toBe(true);
  online = true;
  await push(app.env.refreshPage);
  await click('End call');
  expect(page()).toContain('Could not confirm that the call ended.');
  refuseEnd = false;
  await click('End call');
  expect(ended).toEqual(['displayed-call', 'displayed-call']);
  expect(named('End call')).toBeUndefined();
  expect(app.log).not.toContain('create');
  expect(app.log).not.toContain('finish');
});

test('revoked sign-in clears the call while a network error retains it', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  let issue: Error | undefined;
  const title = 'Call in progress';
  app.ports.api.callStatus = () =>
    issue
      ? Promise.reject(issue)
      : Promise.resolve({
          call: {
            id: 'ongoing',
            conversationId: conversationId(2),
            title: 'Project handover call',
            state: 'ready',
            durationSeconds: 30,
          },
        });
  await render(app);
  expect(page()).toContain(title);
  issue = new Error('Offline');
  await push(app.env.refreshPage);
  expect(page()).toContain('Call status unavailable');
  expect(page()).toContain('0:30');

  for (const status of [401, 403]) {
    issue = new ApiError(status);
    await push(app.env.refreshPage);
    expect(page()).not.toContain(title);
    expect(named('End call')).toBeUndefined();
    issue = undefined;
    await push(app.env.refreshPage);
    expect(page()).toContain(title);
  }
  await push(() => app.events().signIn?.());
  expect(page()).not.toContain(title);
  expect(named('End call')).toBeUndefined();
});

test('start, interrupt and end run one call and failures are explained', async () => {
  const app = fakes();
  await render(app);
  expect(page()).toContain('What can I do for you?');
  expect(page()).not.toContain('Working in');
  await click('Start conversation');
  expect(app.log).toContain('create');
  expect(page()).toContain('Listening');
  expect(page()).toContain('Speak after the tone.');
  expect(named('Start call')).toBeUndefined();
  // The key keeps its place; it is inactive while nothing plays.
  expect((get('Interrupt') as HTMLButtonElement).disabled).toBe(true);
  await push(() => app.playing(true));
  expect((get('Interrupt') as HTMLButtonElement).disabled).toBe(false);
  await click('Interrupt');
  await click('End call');
  expect(app.log.filter((line) => line === 'stop' || line === 'finish')).toEqual([
    'stop',
    'finish',
  ]);
  expect(named('Start call')).toBeDefined();
  await click('New conversation');
  for (const reason of ['client_outdated', 'provider_unavailable']) {
    await push(() => app.status(reason, 'idle'));
    expect(page()).toMatch(/Reload|refused the connection/);
  }
  app.fail.add('start');
  await click('Start conversation');
  expect(page()).toContain('Audio could not start');
  app.fail.delete('start');
  app.fail.add('finish');
  await click('Start conversation');
  await click('End call');
  expect(page()).toContain('Audio could not be closed');
});
test('the call header discloses context provenance and clears the value on hangup', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await click('Context window. Context value missing');
  expect(page()).toContain('Context value missing');
  for (const [source, ratio] of [
    ['provider-measured', 0.95],
    ['prompt-estimate', 0.8],
    ['prompt-estimate', 0],
  ] as const) {
    await push(() =>
      app.context({
        type: 'context',
        providerGen: 1,
        adapter: 'fixture-adapter',
        model: 'fixture-model',
        receivedAt: '2026-12-14T12:00:00Z',
        reading: { source, ratio, limit: 128000 },
      }),
    );
    expect(page()).toContain(`${ratio * 100}% used`);
  }
  expect(page()).toContain('fixture-model');
  expect(page()).toContain('Estimated (fixture-adapter)');
  await click('End call');
  expect(named('Context window. 0% used, estimated')).toBeUndefined();
  await click('Start call');
  expect(named('Context window. Context value missing')).toBeDefined();
});

test('the idle warning can be dismissed by continuing, and the provider warning clears on renewal', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => app.status('provider_expiring'));
  expect(page()).toContain('The voice provider is about to disconnect.');
  expect(named('Continue')).toBeUndefined();
  await push(() => app.status('idle_warning', 'active', 'Quiet call ending soon.'));
  expect(page()).toContain('Quiet call ending soon.');
  await click('Continue');
  expect(app.log).toContain('continue call');
  await push(() => app.status('idle_warning_cleared'));
  expect(named('Continue')).toBeUndefined();
  expect(page()).toContain('The voice provider is about to disconnect.');
  await push(() => app.context(undefined));
  expect(page()).not.toContain('The voice provider is about to disconnect.');
  await push(() => app.status('idle_warning'));
  expect(page()).toContain('The call is about to end.');
  await click('End call');
  expect(named('Continue')).toBeUndefined();
});

test('opening a conversation only reads it; Resume selects it and starts the call', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  expect(page()).toContain('Write the notes');
  expect(app.log.filter((line) => line.startsWith('resume'))).toEqual([]);
  await click('Start call');
  expect(app.log).toContain('resume 2');
  expect(page()).toContain('Listening');
  await click('New conversation');
  expect(page()).toContain('Your call is in another conversation');
  expect(get('Start conversation').hasAttribute('disabled')).toBe(true);
  await click('Go to call');
  expect(page()).toContain('Write the notes');
  await click('Import test');
  expect(page()).toContain('Your call is in another conversation');
  await click('End call');
  expect(app.log).toContain('finish');
  await click('Show older');
  expect(named('Older')).toBeDefined();
});
test('live transcript renders as text, updates and never loads remote images', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => {
    app.events().event({ ...spoken(entry(1, 3, 'user', '<b>Hello</b>')), seq: 1 });
  });
  expect(page()).toContain('<b>Hello</b>');
  expect(document.querySelector('[role=log] b')).toBeNull();
  expect(page()).toContain('You now');
  await push(() => {
    app
      .events()
      .event(
        spoken(entry(1, 4, 'agent', '[docs](https://example.com) ![pixel](https://example.com/p)')),
      );
  });
  expect(page()).toContain('Agent result');
  expect(document.querySelector('[role=log] img')).toBeNull();
  expect(document.querySelector('[role=log] a')!.getAttribute('rel')).toBe('noopener noreferrer');
  expect(named('About playback of this answer')).toBeUndefined();
  await push(() => app.events().reload());
  expect(page()).toContain('Fully reload this page');
  await push(() => app.events().signIn!());
  expect(page()).toContain('Sign in again');
});
test('copy uses the original text of just the selected answer as it grows', async () => {
  const app = fakes([], true);
  const first = { ...entry(1, 4, 'assistant', '  Grüß dich.\n'), responseId: 'first' };
  const second = { ...entry(1, 7, 'assistant', '  Grüß dich.\n'), origin: 'typed' } as const;
  const continuation = '\n```ts\n' + '  const größe = "Öl";\n'.repeat(100) + '```\n';
  await render(app);
  await click('Start conversation');
  await push(() => {
    app.events().event(spoken(entry(1, 3, 'user', 'User words')));
    app.events().event(spoken(first));
    app.events().event(
      spoken({
        ...entry(1, 5, 'agent', 'Tool output'),
        toolEvent: { kind: 'tool_result', tool: 'read', state: 'completed', detail: 'Details' },
      }),
    );
    app.events().event(spoken(entry(1, 6, 'agent', 'Agent update')));
    app.events().event(spoken(second));
  });
  const buttons = all().filter((node) => node.getAttribute('aria-label') === 'Copy answer');
  expect(buttons).toHaveLength(2);
  await push(() => buttons[0]!.click());
  expect(app.env.values.get('clipboard')).toBe(first.text);
  expect(page()).toContain('Copied');

  await push(() => app.events().event(spoken({ ...first, sequence: 8, text: continuation })));
  expect(page()).toContain('Copied earlier text');
  await push(() => buttons[0]!.click());
  expect(app.env.values.get('clipboard')).toBe(first.text + continuation);
  await push(() => buttons[1]!.click());
  expect(app.env.values.get('clipboard')).toBe(second.text);
  expect(get('End call')).toBeDefined();
});

test('clipboard denial keeps the growing raw answer available for manual selection and retry', async () => {
  const app = fakes();
  const copy = app.env.copy.bind(app.env);
  const attempts: string[] = [];
  app.env.copy = (text) => {
    attempts.push(text);
    return Promise.reject(new Error('Clipboard permission denied'));
  };
  const first = { ...entry(1, 3, 'assistant', '  **Grüß dich.**\n'), responseId: 'reply' };
  const continuation = '\n  Grüße aus Köln.';
  await render(app);
  await click('Start conversation');
  await push(() => app.events().event(spoken(first)));
  await click('Copy answer');
  const fallback = document.querySelector<HTMLTextAreaElement>('textarea[readonly]')!;
  expect(fallback.value).toBe(first.text);
  await push(() => app.events().event(spoken({ ...first, sequence: 4, text: continuation })));
  expect(fallback.value).toBe(first.text + continuation);
  expect(attempts).toEqual([first.text]);
  await push(() => fallback.focus());
  expect(fallback.selectionStart).toBe(0);
  expect(fallback.selectionEnd).toBe(fallback.value.length);
  expect(page()).toContain('Copying was blocked.');
  app.env.copy = copy;
  await click('Copy answer');
  expect(document.querySelector('textarea[readonly]')).toBeNull();
  expect(app.env.values.get('clipboard')).toBe(first.text + continuation);
});

test('an uncertain answer and its later played update never show a playback hint', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const first = { ...entry(1, 3, 'assistant', 'A complete answer.'), responseId: 'complete' };
  await push(() => app.events().event({ ...spoken(first), seq: 1 }));
  expect(named('About playback of this answer')).toBeUndefined();
  await push(() => app.events().event({ ...spoken({ ...first, hearing: 'played' }), seq: 2 }));
  expect(named('About playback of this answer')).toBeUndefined();
  expect(
    document.querySelector('[role=log]')?.textContent?.match(/A complete answer\./g),
  ).toHaveLength(1);
  const second = {
    ...entry(1, 4, 'assistant', 'An interrupted answer.'),
    responseId: 'interrupted',
  };
  await push(() => app.events().event({ ...spoken(second), seq: 3 }));
  expect(
    all().filter((node) => node.getAttribute('aria-label') === 'About playback of this answer'),
  ).toHaveLength(0);
});

test('tool disclosures update one row and keep the delayed reply readable when closed', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const callId = parseId('call', 'call_00000000000000000000000001');
  const source = { callId, source: 'fixture', tool: 'ask_session', toolRoundId: 'round' };
  await push(() => {
    app.events().event(
      spoken({
        ...entry(1, 3, 'agent', ''),
        toolEvent: { ...source, kind: 'tool_call', state: 'running', detail: '{"ask":true}' },
      }),
    );
    app.events().event(
      spoken({
        ...entry(1, 4, 'agent', ''),
        toolEvent: { ...source, kind: 'tool_result', state: 'waiting_reply' },
      }),
    );
    app.events().event(
      spoken({
        ...entry(1, 5, 'agent', ''),
        toolEvent: {
          kind: 'tool_call',
          state: 'running',
          tool: 'skills_list',
          toolRoundId: 'round',
        },
      }),
    );
  });
  const details = () => [...document.querySelectorAll<HTMLDetailsElement>('[role=log] details')];
  const group = details()[0]!;
  const first = details()[1]!;
  expect(details()).toHaveLength(3);
  expect(group.open).toBe(false);
  expect(first.open).toBe(false);
  expect(first.querySelector('summary')?.textContent).toContain('Waiting for reply');
  expect(group.querySelector(':scope > summary')?.textContent).toContain(
    'Called ask_session, Listing skills',
  );
  await push(() => {
    app.events().event(spoken(entry(1, 6, 'assistant', 'The build is still running.')));
    app.events().event(
      spoken({
        ...entry(1, 7, 'agent', 'The debug build is ready.'),
        toolEvent: { ...source, kind: 'task_reply', state: 'completed', detail: '{"saved":true}' },
      }),
    );
    app.events().event(
      spoken({
        ...entry(1, 8, 'agent', 'No permission.'),
        taskId: task().id,
        toolEvent: {
          kind: 'agent_result',
          source: 'worker',
          title: 'Run tests',
          tool: 'agent_submit',
          state: 'failed',
        },
      }),
    );
    app.events().event(
      spoken({
        ...entry(1, 9, 'agent', ''),
        toolEvent: { kind: 'tool_result', tool: 'read', state: 'cancelled' },
      }),
    );
  });
  expect(details()).toHaveLength(6);
  expect(details()[0]).toBe(group);
  expect(details()[1]).toBe(first);
  expect(first.querySelector('summary')?.textContent).toContain('Called ask_sessionDone');
  const transcript = document.querySelector('[role=log]')?.textContent ?? '';
  expect(transcript).toMatch(/The build is still running\.[\s\S]*The debug build is ready\./);
  expect(transcript.match(/The debug build is ready\./g)).toHaveLength(1);
  expect(get('View ask_session call').getAttribute('href')).toBe(`#${first.id}`);
  expect(details()[3]?.querySelector('pre')?.textContent).toBe('{"saved":true}');
  expect(details()[4]?.querySelector('summary')?.textContent).toContain(
    'Assigning a task to workerFailed',
  );
  expect(details()[4]?.textContent).toContain('worker · Run tests');
  expect(details()[5]?.querySelector('pre')?.textContent).toBe('No details recorded.');
  let scrolled = false;
  first.scrollIntoView = () => {
    scrolled = true;
  };
  await click('View ask_session call');
  expect(group.open).toBe(true);
  expect(first.open).toBe(true);
  await push(() => {
    first.dispatchEvent(new Event('toggle'));
  });
  expect(scrolled).toBe(true);
  expect(first.querySelector('pre')?.textContent).toBe('{"ask":true}');
});

test('the sidebar and header follow the opening title while the first contribution streams', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const stored = (await app.ports.api.view(conversationId(1))).conversation;
  const first = { ...entry(1, 3, 'user', 'Hi, grü'), inputId: 'opening' };
  const told = (seq: number, title: string) => {
    stored.title = title;
    app.events().event({ ...record(null), type: 'conversations.changed', seq });
  };
  await push(() => {
    app.events().event({ ...spoken(first), seq: 1 });
    told(2, 'Hi, grü');
  });
  expect(named('Hi, grü')).toBeDefined();
  await push(() => {
    app.events().event({ ...spoken({ ...first, sequence: 4, text: 'ß dich.' }), seq: 3 });
    told(4, 'Hi, grüß dich.');
  });
  expect(named('Hi, grüß dich.')).toBeDefined();
  expect(document.querySelector('h1')?.textContent).toBe('Hi, grüß dich.');
});
test('an interrupted answer looks like any other answer', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const first = { ...entry(1, 3, 'assistant', 'A long answer'), responseId: 'cut' };
  await push(() => app.events().event({ ...spoken(first), seq: 1 }));
  expect(named('About playback of this answer')).toBeUndefined();
  expect(page()).not.toContain('Full playback was not confirmed');
  await push(() => app.events().event({ ...spoken({ ...first, hearing: 'interrupted' }), seq: 2 }));
  // A trailing fragment of the same answer does not make it whole again.
  await push(() =>
    app.events().event({ ...spoken({ ...first, sequence: 4, text: ' and more.' }), seq: 3 }),
  );
  expect(page()).toContain('A long answer and more.');
  expect(page()).not.toContain('Interrupted');
  expect(page()).not.toContain('played');
  expect(named('About playback of this answer')).toBeUndefined();
});
test('the answer being played is marked as speaking and no answer gets a playback hint', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const old = { ...entry(1, 3, 'assistant', 'Settled.'), responseId: 'old', hearing: 'played' };
  await push(() =>
    app.events().event({ ...spoken(old as typeof old & { hearing: 'played' }), seq: 1 }),
  );
  const unsettled = { ...entry(1, 4, 'assistant', ' Unconfirmed.'), responseId: 'open' };
  await push(() => app.events().event({ ...spoken(unsettled), seq: 2 }));
  await push(() => app.events().event({ ...spoken(entry(1, 5, 'user', 'Next?')), seq: 3 }));
  // Audio that arrives ahead of its text must not mark an earlier answer.
  await push(() => app.playing(true));
  expect(page()).not.toContain('Speaking');
  const next = { ...entry(1, 6, 'assistant', 'Now talking.'), responseId: 'next' };
  await push(() => app.events().event({ ...spoken(next), seq: 4 }));
  await push(() => app.playing(true));
  expect(page()).toContain('Speaking');
  const hints = () =>
    all().filter((node) => node.getAttribute('aria-label') === 'About playback of this answer');
  expect(hints()).toHaveLength(0);
  await push(() => app.playing(false));
  expect(page()).not.toContain('Speaking');
  expect(hints()).toHaveLength(0);
});
test('a selection made elsewhere reconnects without a running call', async () => {
  const app = fakes();
  await render(app);
  app.log.length = 0;
  const selected = (n: number) =>
    ({ type: 'conversation.selected', sessionId: session(n), data: {} }) as never;
  await push(() => app.events().event(selected(1)));
  expect(app.log).not.toContain('subscribe');
  await push(() => app.events().event(selected(2)));
  expect(app.log).toContain('subscribe');
});
test('a start can be cancelled before the microphone is allowed', async () => {
  const app = fakes();
  await render(app);
  let allow = () => {};
  app.gate = new Promise<void>((resolve) => (allow = resolve));
  await click('Start conversation');
  expect(page()).toContain('Connecting');
  expect((get('Interrupt') as HTMLButtonElement).disabled).toBe(true);
  expect((get('Mute microphone') as HTMLButtonElement).disabled).toBe(true);
  await click('End call');
  await push(allow);
  expect(app.log).not.toContain('create');
  expect(named('Start conversation')).toBeDefined();
});
test('a reconnected stream reads the transcript again', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  app.log.length = 0;
  await push(() => app.events().snapshot(snapshot(1)));
  expect(app.log).toContain('view');
});
test('the selected conversation reads its history again only when its version moved or a read failed', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  await push(() => app.events().snapshot(snapshot(2)));
  app.log.length = 0;
  await push(() => app.events().snapshot(snapshot(2)));
  expect(app.log).not.toContain('view');
  await push(() => app.events().snapshot({ ...snapshot(2), historyVersion: 5 }));
  expect(app.log).toContain('view');
  app.log.length = 0;
  app.fail.add('view');
  await push(() => app.events().snapshot({ ...snapshot(2), historyVersion: 6 }));
  expect(app.log).toContain('view');
  app.fail.delete('view');
  app.log.length = 0;
  // The failed read is tried again at the next snapshot even though its version is unchanged.
  await push(() => app.events().snapshot({ ...snapshot(2), historyVersion: 6 }));
  expect(app.log).toContain('view');
  app.log.length = 0;
  await push(() => app.events().snapshot({ ...snapshot(2), historyVersion: 6 }));
  expect(app.log).not.toContain('view');
});
test('cancelling during the selection leaves the view alone', async () => {
  const app = fakes();
  await render(app);
  let finish = () => {};
  app.slow = new Promise<void>((resolve) => (finish = resolve));
  await click('Start conversation');
  await click('End call');
  await push(finish);
  expect(app.log).toContain('create');
  expect(page()).toContain('What can I do for you?');
});
test('an older page that arrives after a reload is dropped', async () => {
  const app = fakes();
  await render(app);
  let deliver = () => {};
  app.gate = new Promise<void>((resolve) => (deliver = resolve));
  await click('Show older');
  app.gate = Promise.resolve();
  await click('Release notes');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  await push(deliver);
  expect(named('Release notes')).toBeUndefined();
  expect(named('Older')).toBeUndefined();
});
test('leaving the page ends the call and the event stream', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  app.log.length = 0;
  await push(() => app.env.hide());
  expect(app.log).toContain('finish');
  expect(app.log).toContain('disconnect');
});
test('another selection elsewhere reconnects the stream and says why the call ended', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  app.log.length = 0;
  await push(() => app.status('conversation_changed', 'idle'));
  expect(app.log).toContain('subscribe');
  expect(page()).toContain('Another conversation was selected');
});
test('an approval shows once, in the task panel, and answers with its scope', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => {
    app.events().event(record(task()));
    app.events().event(record(permission()));
  });
  expect(page()).toContain('Claude is waiting for approval');
  expect(document.querySelector('main [role=status]')!.textContent).toContain('waiting');
  expect(page()).not.toContain('Run a command?');
  await click('Waiting for approval');
  expect(page().split('Run a command?')).toHaveLength(2);
  expect(page()).toContain('Only part of the activity is shown.');
  const reopen = async () => {
    await push(() => app.events().event(record(permission('resolved'))));
    await push(() => app.events().event(record(permission())));
  };
  await click('This session');
  expect(get('Deny').hasAttribute('disabled')).toBe(true);
  await reopen();
  await click('Deny');
  expect(app.answers.map((answer) => [answer.outcome, answer.scope])).toEqual([
    ['answered', 'session'],
    ['declined', undefined],
  ]);
  await reopen();
  app.fail.add('answer');
  await click('Allow once');
  expect(page()).toContain('The answer was not accepted');
  await push(() => app.events().event(record(permission('resolved'))));
  expect(page()).not.toContain('Run a command?');
  await click('Close tasks');
  expect(page()).not.toContain('Only part of the activity');
});
test('a signed-in browser answers approvals and finds settings in one menu', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  await click('Import test');
  expect(page()).toContain('No tasks yet');
  await push(() => app.events().event(record(permission())));
  await click('Allow once');
  expect(app.answers).toHaveLength(1);
  expect(app.answers[0]).toMatchObject({
    requestId: permission().id,
    outcome: 'answered',
    optionId: 'allow',
    scope: 'once',
  });
  await openMenu(get('Settings'));
  expect(named('Manage sign-in')!.getAttribute('href')).toBe('/auth/session');
  await click('Voice and preferences');
  expect(get('API keys').getAttribute('href')).toBe('/settings/api-keys');
});
test('without a sign-in the card leaves the answer to the voice', async () => {
  const app = fakes();
  app.auth = 'signed-out';
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  await click('Import test');
  await push(() => app.events().event(record(permission())));
  expect(page()).toContain('Answer by voice');
  expect(named('Allow once')).toBeUndefined();
});
test('a late approval conflict reports the accepted choice after the card closes', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  app.env.values.set('ovh.tasks', 'true');
  const sent = Promise.withResolvers<void>();
  app.ports.api.answer = () => sent.promise;
  await render(app);
  await click('Import test');
  await push(() => app.events().event(record(permission())));
  await click('Deny');
  await push(() => app.events().event(record(permission('resolved'))));
  await push(() => sent.reject(new ApiError(409, 'Bereits beantwortet: Allow once')));
  expect(page()).toContain('Bereits beantwortet: Allow once');
  expect(page()).not.toContain('Run a command?');
  await click('Dismiss');
  expect(page()).not.toContain('Bereits beantwortet');
});
test('automatic approval is always marked', async () => {
  const app = fakes();
  app.mode = 'auto';
  await render(app);
  expect(page()).toContain('Auto-approve');
  const changed = (mode: string) =>
    ({ type: 'approvals.mode_changed', sessionId: session(1), data: { mode } }) as never;
  app.mode = 'ask';
  await push(() => app.events().event(changed('ask')));
  expect(page()).not.toContain('Auto-approve');
  app.mode = 'auto';
  await push(() => app.events().event(changed('auto')));
  expect(page()).toContain('Auto-approve');
});
test('speech of the running call appears word by word, history at once', async () => {
  const app = fakes([], true);
  await render(app);
  await click('Release notes');
  expect(page()).toContain('Write the notes');
  expect(document.querySelector('[role=log] .word')).toBeNull();
  await click('Start call');
  await push(() =>
    app.events().event(spoken({ ...entry(2, 9, 'user', 'one two three'), providerGen: 1 })),
  );
  expect(page()).not.toContain('three');
  for (let i = 0; i < 4; i++) await push(app.env.tick);
  expect(
    [...document.querySelectorAll('[role=log] .word')].map((node) => node.textContent),
  ).toEqual(['one ', 'two ', 'three']);
  await push(() => app.events().event(spoken(entry(2, 10, 'assistant', 'go on **now** `x y`'))));
  for (let i = 0; i < 4; i++) await push(app.env.tick);
  expect(page()).toContain('go on');
  expect(document.querySelectorAll('[role=log] .word').length).toBeGreaterThan(3);
});
test('the line in the transcript steps back while the task panel is open', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => app.events().event(record(permission())));
  expect(named('Waiting for approval')).toBeDefined();
  expect(page()).toContain('An agent is waiting for approval');
  // The transcript line says it, so the header does not say it a second time.
  expect(named('An agent is waiting for approval')).toBeUndefined();
  await click('New conversation');
  expect(named('Waiting in selected conversation: Import test')).toBeDefined();
  await click('Go to call');
  await click('Waiting for approval');
  expect(named('Waiting for approval')).toBeUndefined();
});
test('equal conversation titles cannot move an open question or a late event to another history', async () => {
  const app = fakes();
  const conversations = app.ports.api.conversations.bind(app.ports.api);
  app.ports.api.conversations = async (cursor) => {
    const page = await conversations(cursor);
    return {
      ...page,
      conversations: page.conversations.map((item) => ({ ...item, title: 'Same title' })),
    };
  };
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  const open = async (index: number) => {
    const button = all().filter((node) => node.textContent.trim() === 'Same title')[index]!;
    await push(() => button.click());
  };
  await open(0);
  await push(() => app.events().event(record(permission())));
  expect(named('Allow once')).toBeDefined();
  await open(1);
  expect(page()).toContain('Write the notes');
  expect(page()).not.toContain('Run a command?');
  expect(named('Allow once')).toBeUndefined();
  await push(() => app.events().event(record(task('running'))));
  expect(page()).not.toContain('Fix the import test');
  await click('Open selected conversation');
  expect(page()).not.toContain('Write the notes');
  expect(document.activeElement?.textContent).toBe('Tasks');
  await click('Allow once');
  expect(app.answers.map(({ requestId }) => requestId)).toEqual([parseId('req', permission().id)]);
  expect(app.log.filter((line) => line.startsWith('resume'))).toEqual([]);
});

test('selection clears the old activity before a new snapshot and discards late callbacks', async () => {
  const app = fakes();
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  await click('Import test');
  const old = app.events();
  await push(() => old.event(record(permission())));
  expect(named('Allow once')).toBeDefined();
  const subscribe = app.ports.subscribe;
  const gate = Promise.withResolvers<void>();
  app.ports.subscribe = (consumer) => {
    let disconnect: (() => void) | undefined;
    void gate.promise.then(() => (disconnect = subscribe(consumer)));
    return () => disconnect?.();
  };
  await push(() =>
    old.event({ ...record(null), type: 'conversation.selected', sessionId: session(2) } as never),
  );
  await push(() => old.snapshot({ ...snapshot(1), tasks: [task()] }));
  expect(named('Allow once')).toBeUndefined();
  expect(page()).not.toContain('Fix the import test');
  await push(gate.resolve);
  await push(() => app.events().snapshot(snapshot(2)));
  await click('Release notes');
  await push(() => app.events().event(record(permission())));
  expect(named('Allow once')).toBeUndefined();
  expect(page()).not.toContain('Run a command?');
});
test('a remote task links to its transcript until a confirmed result replaces that link', async () => {
  const app = fakes();
  app.env.values.set('ovh.tasks', 'true');
  await render(app);
  await click('Import test');
  const callId = parseId('call', 'call_00000000000000000000000001');
  const update = (
    sequence: number,
    kind: 'tool_result' | 'task_reply',
    state: 'waiting_reply' | 'input_required' | 'unknown' | 'completed',
  ) =>
    push(() =>
      app.events().event(
        spoken({
          ...entry(1, sequence, 'agent', state),
          toolEvent: { callId, kind, state, source: 'fixture', tool: 'check' },
        }),
      ),
    );
  await update(1, 'tool_result', 'waiting_reply');
  expect(get('View in transcript').getAttribute('href')).toBe(`#tool-${callId}`);
  for (const [sequence, state] of [
    [2, 'input_required'],
    [3, 'unknown'],
  ] as const) {
    await update(sequence, 'task_reply', state);
    expect(named('View result')).toBeUndefined();
    expect(get('View in transcript').getAttribute('href')).toBe(`#result-${sequence}`);
  }
  await update(4, 'task_reply', 'completed');
  expect(named('View in transcript')).toBeUndefined();
  expect(all().filter((node) => node.textContent.trim() === 'View result')).toHaveLength(1);
  expect(get('View result').getAttribute('href')).toBe('#result-4');
  // The link takes the reader to the message.
  await click('View result');
  expect(document.activeElement?.id).toBe('result-4');
});
test('on a phone a task link closes the page before the message takes focus', async () => {
  const app = fakes([narrowQuery]);
  await render(app);
  await click('Show conversations');
  await click('Import test');
  const callId = parseId('call', 'call_00000000000000000000000001');
  await openMenu(get('More'));
  await click('Tasks');
  await push(() =>
    app.events().event(
      spoken({
        ...entry(1, 1, 'agent', 'waiting_reply'),
        toolEvent: {
          callId,
          kind: 'tool_result',
          state: 'waiting_reply',
          source: 'fixture',
          tool: 'check',
        },
      }),
    ),
  );
  await click('View in transcript');
  expect(named('Back')).toBeUndefined();
  expect(document.activeElement?.closest('details')?.id).toBe(`tool-${callId}`);
});

test('recorded agent routes follow the history being read', async () => {
  const app = fakes();
  app.env.values.set('ovh.tasks', 'true');
  for (const index of [1, 2]) {
    const result = entry(index, index, 'agent', 'Stored task result');
    app.histories[result.conversationId] = [
      {
        ...result,
        taskId: parseId('task', 'task_' + String(index).repeat(26)),
        toolEvent: {
          kind: 'agent_result',
          tool: 'agent_submit',
          state: 'completed',
          source: 'worker',
          ...(index === 1 ? { executionRoute: 'agent_managed' } : {}),
        },
      },
    ];
  }
  await render(app);
  const tasks = () => document.querySelector('aside[aria-label="Tasks"]')?.textContent;
  await click('Import test');
  expect(tasks()).toContain('Agent-managed access');
  await click('Release notes');
  expect(tasks()).toContain('Execution route unknown');
  expect(tasks()).not.toContain('Agent-managed access');
  await click('Import test');
  expect(tasks()).toContain('Agent-managed access');
});

test('deleting asks first, explains unfinished work and leaves the deleted view', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  app.busy.push(task('running'));
  await openOptions('Release notes');
  await click('Delete');
  expect(page()).toContain('Delete conversation?');
  await click('Cancel');
  expect(app.log).not.toContain('remove');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  expect(page()).toContain('Tasks are still running');
  expect(page()).toContain('Fix the import test');
  await click('Close');
  app.busy.length = 0;
  app.fail.add('remove');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  expect(page()).toContain('could not be deleted');
  app.fail.delete('remove');
  await click('Delete');
  expect(named('Release notes')).toBeUndefined();
  expect(page()).toContain('What can I do for you?');
});
test('rename validates the title and keeps the editor open for a retry', async () => {
  const app = fakes();
  await render(app);
  await openOptions('Release notes');
  await click('Rename');
  const input = document.querySelector<HTMLInputElement>('#conversation-title')!;
  expect(input.value).toBe('Release notes');
  const change = (title: string) =>
    push(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, title);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await change('  ');
  expect(get('Save').hasAttribute('disabled')).toBe(true);
  await push(() =>
    input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(app.log).not.toContain('rename');
  await change('x'.repeat(121));
  expect(page()).toContain('Use up to 120 characters.');
  expect(get('Save').hasAttribute('disabled')).toBe(true);
  await change('  Print run  ');
  app.fail.add('rename');
  await click('Save');
  expect(page()).toContain('Could not save the title. Try again.');
  expect(input.value).toBe('  Print run  ');
  app.fail.delete('rename');
  await click('Save');
  expect(named('Options for Print run')).toBeDefined();
  await openOptions('Print run');
  await click('Rename');
  await click('Cancel');
  expect(named('Save')).toBeUndefined();
  expect(app.log.filter((line) => line === 'rename')).toHaveLength(2);
});

function folderName(value: string) {
  return push(() => {
    const input = document.querySelector<HTMLInputElement>('#folder-name')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('folder names, loading, conflicts and empty deletion are handled in the sidebar', async () => {
  const app = fakes();
  const api = app.ports.api;
  const folders: ConversationFolder[] = [{ id: 2, name: 'Archive' }];
  const first = Promise.withResolvers<never>();
  api.conversationFolders = () => first.promise;
  await render(app);
  expect(page()).toContain('Loading folders…');
  await push(() => first.reject(new Error('Offline')));
  expect(page()).toContain('Folders could not be loaded.');
  api.conversationFolders = (cursor) =>
    Promise.resolve(
      cursor ? { folders: folders.slice(1) } : { folders: folders.slice(0, 1), nextCursor: 2 },
    );
  await click('Try again');

  await click('New folder');
  expect(get('Create folder').hasAttribute('disabled')).toBe(true);
  await folderName('x'.repeat(121));
  expect(page()).toContain('Use up to 120 characters.');
  await folderName(' Working notes ');
  const saving = Promise.withResolvers<ConversationFolder>();
  api.createConversationFolder = () => saving.promise;
  await click('Create folder');
  expect(get('Saving…').hasAttribute('disabled')).toBe(true);
  await push(() => saving.reject(new Error('Offline')));
  expect(page()).toContain('Could not save. Try again.');
  api.createConversationFolder = (name) => {
    const item = { id: 1, name };
    folders.push(item);
    return Promise.resolve(item);
  };
  await click('Create folder');
  expect(get('Working notes')).toBeDefined();

  await openMenu(get('Options for folder Working notes'));
  await click('Rename folder');
  expect(document.querySelector<HTMLInputElement>('#folder-name')?.value).toBe('Working notes');
  await click('Cancel');
  await openMenu(get('Options for folder Working notes'));
  await click('Rename folder');
  await folderName('Archive');
  api.renameConversationFolder = () =>
    Promise.reject(new ApiError(409, 'A folder already has that name'));
  await click('Save');
  expect(page()).toContain('A folder already has that name');
  await folderName('Release folder');
  api.renameConversationFolder = (id, name) => {
    const item = folders.find((item) => item.id === id)!;
    item.name = name;
    return Promise.resolve(item);
  };
  await click('Save');
  expect(get('Release folder')).toBeDefined();

  await openMenu(get('Options for folder Release folder'));
  api.deleteConversationFolder = () =>
    Promise.reject(new ApiError(409, 'Move conversations out before deleting this folder'));
  await click('Delete folder');
  expect(page()).toContain('Move conversations out before deleting this folder');
  await openMenu(get('Options for folder Release folder'));
  const deleting = Promise.withResolvers<ConversationFolder>();
  api.deleteConversationFolder = () => deleting.promise;
  await click('Delete folder');
  expect(page()).toContain('Deleting folder…');
  await push(() => deleting.resolve(folders.pop()));
  expect(named('Release folder')).toBeUndefined();
});

test('pin, archive and restore use the row identity and preserve the viewed history', async () => {
  const app = fakes();
  const api = app.ports.api;
  const recent = await api.conversations();
  const [other, saved] = recent.conversations;
  const folder = { id: 1, name: 'Website' };
  let current = { ...saved!, conversationFolder: folder };
  let pending = Promise.resolve();
  const requests: Parameters<typeof api.organizeConversation>[] = [];
  api.conversations = (_cursor, _folder, archived) => {
    const active = current.archived
      ? [other!]
      : current.pinned
        ? [current, other!]
        : [other!, current];
    return Promise.resolve({
      conversations: archived ? (current.archived ? [current] : []) : active,
      selectedId: recent.selectedId,
    });
  };
  api.organizeConversation = async (id, change) => {
    requests.push([id, change]);
    expect(id).toBe(current.id);
    await pending;
    current = { ...current, ...change };
    return current;
  };
  const nav = () => document.querySelector<HTMLElement>('nav[aria-label="Conversations"]')!;
  const items = () =>
    [...nav().querySelectorAll('li > div > button:first-child')].map((row) => row.textContent);
  const title = current.title;
  const action = async (name: string) => {
    await openOptions(title);
    await click(name);
  };
  await render(app);
  await click(title);
  await action('Pin to top');
  expect(items()).toEqual(['Pinned:' + title, other!.title]);
  expect(nav().textContent).toContain('Conversation pinned.');

  const archive = Promise.withResolvers<void>();
  pending = archive.promise;
  await action('Archive conversation');
  expect(nav().textContent).toContain('Saving conversation changes…');
  const menuName = 'Options for ' + title;
  get(menuName).focus();
  await push(archive.resolve);
  expect(nav().textContent).toContain('Conversation moved to Archive.');
  expect(named(menuName)).toBeUndefined();
  expect(document.activeElement).toBe(get('Archive'));
  expect(page()).toContain('Write the notes');

  await click('Archive');
  expect(document.activeElement).toBe(get('All conversations'));
  expect(items()).toEqual(['Pinned:' + title + folder.name]);
  const restore = Promise.withResolvers<void>();
  pending = restore.promise;
  await action('Restore from archive');
  await push(() => restore.reject(new Error('Offline')));
  expect(nav().querySelector('[role="alert"]')?.textContent).toContain(
    'Could not restore this conversation. Open its options to try again.',
  );
  expect(named(menuName)).toBeDefined();

  const retry = Promise.withResolvers<void>();
  pending = retry.promise;
  await action('Restore from archive');
  get(menuName).focus();
  await push(retry.resolve);
  expect(nav().textContent).toContain('Conversation restored.');
  expect(nav().textContent).toContain('No archived conversations.');
  expect(document.activeElement).toBe(get('All conversations'));
  await click('All conversations');
  expect(document.activeElement).toBe(get('Archive'));
  expect(items()).toEqual(['Pinned:' + title, other!.title]);
  await action('Unpin');
  expect(nav().textContent).toContain('Conversation unpinned.');
  expect(items()).toEqual([other!.title, title]);
  expect(requests).toEqual([
    [current.id, { pinned: true }],
    [current.id, { archived: true }],
    [current.id, { archived: false }],
    [current.id, { archived: false }],
    [current.id, { pinned: false }],
  ]);
  expect(app.log.filter((line) => /^(resume|start|finish)/.test(line))).toEqual([]);
});

test('moving from the recent list and out of a folder preserves the opened conversation', async () => {
  const app = fakes();
  const api = app.ports.api;
  const folder = { id: 1, name: 'Website' };
  const id = conversationId(2);
  const recent = await api.conversations();
  let current = recent.conversations.find((entry) => entry.id === id)!;
  let loadFailed = true;
  api.conversationFolders = () => Promise.resolve({ folders: [folder] });
  api.conversations = (_cursor, folderId) => {
    if (folderId && loadFailed) return Promise.reject(new Error('Offline'));
    return Promise.resolve(
      folderId
        ? {
            conversations: current.conversationFolder ? [current] : [],
            selectedId: recent.selectedId,
          }
        : recent,
    );
  };
  api.moveConversation = (target, folderId) => {
    expect(target).toBe(id);
    if (folderId === folder.id) current = { ...current, conversationFolder: folder };
    else {
      current = { ...current };
      delete current.conversationFolder;
    }
    return Promise.resolve(current);
  };
  const destination = () => document.querySelector<HTMLSelectElement>('#conversation-folder')!;
  await render(app);
  await click('Release notes');
  await openOptions('Release notes');
  await click('Move to folder');
  expect(get('Move').hasAttribute('disabled')).toBe(true);
  await click('Cancel');
  await openOptions('Release notes');
  await click('Move to folder');
  await push(() => {
    destination().value = '1';
    destination().dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('Move');
  await click('Website');
  expect(page()).toContain('Conversations could not be loaded.');
  loadFailed = false;
  await click('Try again');
  expect(get('Release notes').getAttribute('aria-current')).toBe('page');
  await openOptions('Release notes');
  await click('Move to folder');
  expect(destination().value).toBe('1');
  await push(() => {
    destination().value = '';
    destination().dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('Remove from folder');
  expect(page()).toContain('This folder is empty.');
  await click('All conversations');
  expect(get('Release notes').getAttribute('aria-current')).toBe('page');
  expect(app.log).not.toContain('resume');
});

test('a saved title updates a viewed live conversation and stays through later fragments', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  const stored = (await app.ports.api.view(conversationId(1))).conversation;
  const publishTitle = (title: string, seq: number) => {
    Object.assign(stored, { title, titleSource: 'manual' });
    app.events().event({
      ...record(null),
      type: 'conversation.title',
      sessionId: stored.sessionId,
      data: null,
      seq,
    });
  };
  await push(() => publishTitle('Paper order', 2));
  expect(named('Options for Paper order')).toBeDefined();
  await push(() => publishTitle('New conversation', 3));
  await push(() => app.events().event(spoken(entry(1, 4, 'user', 'Further voice transcript'))));
  expect(named('Options for New conversation')).toBeDefined();
  expect(document.querySelector('h1')?.textContent).toContain('New conversation');
  expect(document.querySelector('header')?.textContent).not.toContain('New conversation');
  expect(page()).toContain('Further voice transcript');
  expect(app.log.filter((line) => line.startsWith('resume'))).toEqual([]);
});

test('export retries the requested history and downloads once after a successful read', async () => {
  const app = fakes([narrowQuery]);
  const id = conversationId(2);
  app.histories[id] = [entry(2, 1, 'user', 'Grüße aus dem gespeicherten Gespräch')];
  const view = app.ports.api.view.bind(app.ports.api);
  const downloads: { file: Blob; name: string }[] = [];
  app.env.download = (file, name) => downloads.push({ file, name });
  const waiting = Promise.withResolvers<never>();
  const outcomes = [() => waiting.promise, () => view(conversationId(1)), () => view(id)];
  app.ports.api.view = (requested, options) => {
    if (requested !== id) return view(requested);
    expect(options?.includeAttachmentStatus).toBe(true);
    return outcomes.shift()!();
  };
  await render(app);
  await click('Show conversations');
  await click('Import test');
  await click('Show conversations');
  const start = async () => {
    await openOptions('Release notes');
    await click('Download Markdown');
  };
  await start();
  expect(page()).toContain('Preparing download…');
  expect(downloads).toEqual([]);
  await click('Close conversations');
  await push(() => waiting.reject(new Error('Page two failed')));
  await click('Show conversations');
  expect(page()).toContain('Could not download. Try Download Markdown again.');
  expect(downloads).toEqual([]);
  await start();
  expect(page()).toContain('Could not download. Try Download Markdown again.');
  expect(downloads).toEqual([]);
  await start();
  expect(page()).toContain('Download started.');
  expect(downloads).toHaveLength(1);
  const { file, name } = downloads[0]!;
  expect(file.type).toBe('text/markdown;charset=utf-8');
  expect(await file.text()).toContain('Grüße aus dem gespeicherten Gespräch');
  expect(name).toBe(`Release notes-${id}.md`);
  expect(get('Import test').getAttribute('aria-current')).toBe('page');
});

test('conversation files group exact references, keep their sources, and recover after an interrupted check', async () => {
  const app = fakes();
  const id = conversationId(2);
  const attachment = (owner: string, digit: string) => ({
    kind: 'file' as const,
    reference: `/v1/conversations/${owner}/attachments/upl_${digit.repeat(26)}`,
    name: 'Proposal.pdf',
    availability: 'available' as const,
  });
  const first = attachment(id, '1');
  const second = attachment(id, '2');
  const foreign = attachment(conversationId(1), '3');
  const result = entry(2, 102, 'assistant', 'A structured tool result');
  const callId = parseId('call', `call_${'1'.repeat(26)}`);
  app.histories[id] = [
    { ...entry(2, 1, 'user', 'First proposal'), origin: 'typed', attachments: [first] },
    ...Array.from({ length: 99 }, (_, index) => ({
      ...entry(2, index + 2, 'user', 'Filler'),
      origin: 'typed' as const,
    })),
    {
      ...entry(2, 101, 'user', 'Compare both proposals'),
      origin: 'typed',
      attachments: [first, second, foreign],
    },
    {
      ...result,
      attachments: [second],
      toolEvent: {
        kind: 'tool_result',
        state: 'completed',
        tool: 'read_proposal',
        callId,
      },
    },
    {
      ...entry(2, 103, 'assistant', `File path in plain text: ${foreign.reference}`),
      origin: 'typed',
    },
  ];
  const downloads: string[] = [];
  app.env.download = (_, name) => downloads.push(name);
  const view = app.ports.api.view.bind(app.ports.api);
  app.ports.api.view = (requested, options) => {
    expect(options?.includeAttachmentStatus).toBe(true);
    return view(requested).then((value) => structuredClone(value));
  };
  await render(app);
  await click('Import test');
  expect((get('Texts and files, None yet') as HTMLButtonElement).disabled).toBe(true);
  await click('Release notes');
  // The window holds only the newest entries, so the count may be short until the list opens.
  await click('Texts and files, 3+ in this conversation');
  const list = document.querySelector('[aria-label="Conversation files"]')!;
  expect(list.querySelectorAll('li')).toHaveLength(3);
  expect(list.textContent).toContain('Reference only');
  expect(document.querySelector(`a[href="${foreign.reference}"]`)).toBeNull();
  expect(downloads).toEqual([]);
  await click('Go to message 1 for Proposal.pdf');
  expect(document.activeElement?.textContent).toContain('First proposal');
  await click('Go to message 102 for Proposal.pdf');
  expect(document.activeElement?.closest('details')?.id).toBe(`tool-${callId}`);
  app.ports.api.downloadAttachment = (owner, upload) => {
    expect(owner).toBe(id);
    return upload.endsWith('1')
      ? Promise.reject(new ApiError(404))
      : Promise.resolve(new Blob(['second']));
  };
  await click('Download Proposal.pdf from message 1');
  expect(list.firstElementChild?.textContent).toContain('Missing');
  expect(downloads).toEqual([]);
  await click('Download Proposal.pdf from message 101');
  expect(downloads).toEqual(['Proposal.pdf']);

  app.fail.add('view');
  await click('Refresh');
  expect(page()).toContain('Showing the last known status.');
  expect(list.querySelectorAll('li')).toHaveLength(3);
  expect(list.firstElementChild?.textContent).toContain('Missing');
  app.fail.delete('view');
  await click('Refresh');
  expect(page()).not.toContain('Showing the last known status.');
  expect(list.firstElementChild?.textContent).toContain('Available');
  expect(app.log.filter((line) => /^(resume|start|finish)/u.test(line))).toEqual([]);
});

test('file status refreshes on return and an interrupted download can retry the same file', async () => {
  const app = fakes();
  const id = conversationId(2);
  const file: import('@ovh/core/contracts').TranscriptAttachment = {
    kind: 'file',
    name: 'Receipt.pdf',
    reference: `/v1/conversations/${id}/attachments/upl_${'4'.repeat(26)}`,
    availability: 'available',
  };
  app.histories[id] = [
    {
      ...entry(2, 1, 'user', 'Recorded files'),
      origin: 'typed',
      attachments: [
        file,
        {
          kind: 'file',
          name: 'New file',
          reference: `/v1/conversations/${id}/attachments/upl_${'5'.repeat(26)}`,
        },
      ],
    },
  ];
  const pageWatchers = new Set<() => void>();
  const pageChanged = () => pageWatchers.forEach((work) => work());
  let visible = false;
  app.env.pageVisible = () => visible;
  app.env.watchPage = (work) => {
    pageWatchers.add(work);
    return () => {
      pageWatchers.delete(work);
    };
  };
  const view = app.ports.api.view.bind(app.ports.api);
  let reads = 0;
  app.ports.api.view = (requested, options) => {
    if (requested === id) reads++;
    return view(requested, options).then((value) => structuredClone(value));
  };
  const waiting = Promise.withResolvers<Blob>();
  let downloads = 0;
  app.ports.api.downloadAttachment = (conversation, upload) => {
    expect(conversation).toBe(id);
    expect(file.reference.endsWith(upload)).toBe(true);
    return ++downloads === 1 ? waiting.promise : Promise.reject(new ApiError(403));
  };

  await render(app);
  await click('Release notes');
  // The list is its own area now; the conversation carries no file list.
  expect(document.querySelector('[aria-label="Conversation files"]')).toBeNull();
  await click('Texts and files, 2 in this conversation');
  expect(page()).toContain('Status not checked');
  const before = reads;
  await push(pageChanged);
  expect(reads).toBe(before);
  visible = true;
  await push(pageChanged);
  expect(reads).toBeGreaterThan(before);

  const download = 'Download Receipt.pdf from message 1';
  await click(download);
  expect(page()).toContain('Downloading…');
  expect(get(download).getAttribute('aria-disabled')).toBe('true');
  await click(download);
  expect(downloads).toBe(1);
  await push(() => waiting.reject(new TypeError('Connection lost')));
  expect(page()).toContain('Temporarily unavailable');
  expect(get(download).getAttribute('aria-disabled')).toBe('false');
  await click(download);
  expect(downloads).toBe(2);
  expect(page()).toContain('Access denied');
  expect(get(download).getAttribute('aria-disabled')).toBe('true');
  await click('Close texts and files');
  const closed = reads;
  await push(pageChanged);
  expect(reads).toBe(closed);
});

test('loading failures are shown instead of an empty success', async () => {
  const app = fakes();
  await render(app);
  app.fail.add('view');
  await click('Release notes');
  expect(page()).toContain('This conversation could not be loaded.');
  app.fail.add('list');
  await click('Start conversation').catch(() => {});
  await click('Show older').catch(() => {});
  expect(page()).toContain('Conversations could not be loaded.');
});
test('side bars collapse and the theme choice persists', async () => {
  const app = fakes();
  await render(app);
  await click('Hide conversations');
  expect(named('New conversation')).toBeUndefined();
  expect(app.env.values.get('ovh.conversations')).toBe('false');
  await click('Show conversations');
  expect(named('New conversation')).toBeDefined();
  await click('Tasks');
  expect(app.env.values.get('ovh.tasks')).toBe('true');
  await click('Tasks');
  expect(app.env.values.get('ovh.tasks')).toBe('false');
  // Light and dark moved to Settings, where it is rarely needed.
  expect(named('Use dark theme')).toBeUndefined();
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  await click('Device');
  await chooseFrom(get('Theme'), 'dark');
  expect(app.env.dark).toBe(true);
  await chooseFrom(get('Theme'), 'light');
  expect(app.env.values.get('ovh.theme')).toBe('light');
});
test('narrow screens use drawers that close after a choice', async () => {
  const app = fakes([narrowQuery]);
  await render(app);
  expect(named('New conversation')).toBeUndefined();
  await click('Show conversations');
  await click('Release notes');
  expect(named('New conversation')).toBeUndefined();
  expect(page()).toContain('Write the notes');
  await openMenu(get('More'));
  await click('Tasks');
  expect(page()).toContain('No tasks yet');
  await click('Back');
  expect(page()).not.toContain('No tasks yet');
  await push(() => {
    app.env.queries.delete(narrowQuery);
    app.env.change();
  });
  expect(named('New conversation')).toBeDefined();
});
test('a side area takes focus, closes with Escape on a desktop', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await click('Usage');
  const area = () => document.querySelector('aside[aria-label="Call cost"]');
  expect(area()).not.toBeNull();
  expect(document.activeElement?.textContent).toBe('Call cost');
  await push(() =>
    area()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(area()).toBeNull();
  await click('Tasks');
  expect(named('Close tasks')).toBeDefined();
  await click('Close tasks');
});
test('a side area on a phone is a page with Back', async () => {
  const area = () => document.querySelector('aside[aria-label="Call cost"]');
  const phone = fakes([narrowQuery]);
  await render(phone);
  await click('Start conversation');
  await openMenu(get('More'));
  await click('Usage');
  expect(named('Close call cost')).toBeUndefined();
  await click('Back');
  expect(area()).toBeNull();
});
test('a drawer also closes from the keyboard', async () => {
  const app = fakes([narrowQuery]);
  await render(app);
  await click('Show conversations');
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await Promise.resolve();
  });
  await settle();
  expect(named('New conversation')).toBeUndefined();
});
test('the shipped entry mounts on real browser adapters', async () => {
  expect(browserPorts().env.matches('(min-width: 1px)')).toBeBoolean();
  await refuse();
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  expect(page()).toContain('Setup status is unavailable.');
});
test('the browser download uses a temporary local link', () => {
  let link: HTMLAnchorElement | undefined;
  const clicked = (event: Event) => {
    event.preventDefault();
    if (event.target instanceof HTMLAnchorElement) link = event.target;
  };
  document.body.addEventListener('click', clicked);
  try {
    browserPorts().env.download(new Blob(['export']), 'conversation.md');
    expect(link?.download).toBe('conversation.md');
    expect(link?.href).toStartWith('blob:');
    expect(link?.isConnected).toBe(false);
  } finally {
    document.body.removeEventListener('click', clicked);
  }
});
test('the bundle entry mounts the app and stops its stream when the page goes', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    await import('../../apps/web/client');
  });
  await settle();
  expect(named('Try again')).toBeDefined();
  await push(() => window.dispatchEvent(new Event('pagehide')));
});

function field(
  key: string,
  label: string,
  options: [string, ...string[]],
  labels = options,
): LiveAdapterDescriptor['settings'][number] {
  const format = (value: string, index: number) => ({ value, label: labels[index] ?? value });
  return {
    key,
    label,
    kind: 'choice',
    writable: 'browser',
    options: [format(options[0], 0), ...options.slice(1).map((value, i) => format(value, i + 1))],
  };
}
function changed(values: AdapterSettingsValues): LiveSettingsInput {
  return { adapters: { 'gpt-live': { configVersion: 1, values } } };
}
function voiceSettings(value: Fakes) {
  const defaults = { model: 'gpt-live-1.1', voice: 'nuri', transport: 'webrtc' };
  const initial: LiveSettings = {
    selected: 'gpt-live',
    selectedOrigin: 'global',
    applies: 'next-call',
    adapters: [
      {
        descriptor: {
          id: 'gpt-live',
          label: 'OpenAI GPT-Live',
          status: 'stable',
          configVersion: 1,
          settings: [
            field('model', 'Live model', ['gpt-live-1.1'], ['GPT-Live 1.1']),
            field('voice', 'Voice', ['nuri', 'juni'], ['Nuri', 'Juni']),
            field('transport', 'Transport', ['webrtc', 'websocket'], ['WebRTC', 'WebSocket']),
          ],
        },
        values: { ...defaults },
        defaults,
        overrides: {},
        origins: { voice: 'global' },
        selectable: true,
        issues: [],
      },
      {
        descriptor: {
          id: 'fake',
          label: 'Offline test adapter',
          status: 'stable',
          configVersion: 1,
          settings: [],
        },
        values: {},
        defaults: {},
        overrides: {},
        origins: {},
        issues: [],
        selectable: true,
      },
    ],
  };
  let settings = initial;
  const saves: LiveSettingsInput[] = [];
  value.ports.api.liveSettings = () => Promise.resolve(settings);
  value.ports.api.saveLiveSettings = (input) => {
    saves.push(input);
    settings = {
      ...settings,
      selected: input.adapter ?? settings.selected,
      adapters: settings.adapters.map((item) => {
        const overrides = input.adapters?.[item.descriptor.id]?.values;
        return overrides
          ? {
              ...item,
              overrides,
              values: { ...item.defaults, ...overrides },
              origins: { voice: overrides.voice ? 'browser-settings' : 'global' },
            }
          : item;
      }),
    };
    return Promise.resolve(settings);
  };
  return { initial, saves };
}
const activePanel = () => [...document.querySelectorAll('main')].at(-1)!;
/** A busy select stays focusable, so it is aria-disabled instead of disabled. */
const busy = (node: HTMLElement) => node.getAttribute('aria-disabled') === 'true';
function combo(label: string): HTMLElement {
  const fields = '[role=combobox], button[aria-describedby$="-value"]';
  const node = [...activePanel().querySelectorAll<HTMLElement>(fields)].find(
    (item) => item.getAttribute('aria-label') === label,
  );
  if (!node) throw new Error(`No select ${label}`);
  return node;
}
async function choose(label: string, value: string) {
  return chooseFrom(combo(label), value);
}
async function chooseFrom(trigger: HTMLElement, value: string) {
  // The voice list opens and chooses by click, a select by key.
  const list = trigger.getAttribute('role') !== 'combobox';
  if (list) await act(() => Promise.resolve(trigger.click()));
  else await openMenu(trigger);
  await act(() => Bun.sleep(20));
  const item = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(
    (node) => node.dataset['value'] === value,
  );
  if (!item) throw new Error(`No option ${value}: ${document.body.textContent}`);
  await act(async () => {
    item.focus();
    if (list) item.click();
    else item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
  });
  await settle();
}
async function settings(value: Fakes) {
  await render(value);
  await openMenu(get('Settings'));
  await click('Voice and preferences');
}

test('Settings saves only changed values immediately, shows friendly labels and restores profile defaults', async () => {
  const value = fakes();
  const { saves } = voiceSettings(value);
  await settings(value);
  expect(activePanel().textContent).toContain('GPT-Live 1.1');
  expect(activePanel().textContent).toContain('Only option for this provider');
  await click('Voice & audio');
  expect(document.activeElement?.textContent).toBe('Voice & audio');
  expect(combo('Voice').textContent).toContain('Nuri');
  expect(saves).toEqual([]);
  await choose('Voice', 'nuri');
  expect(saves).toEqual([]);
  await choose('Voice', 'juni');
  expect(saves.at(-1)).toEqual(changed({ voice: 'juni' }));
  expect(activePanel().querySelector('footer')!.textContent).toContain('Saved');
  await push(() => value.env.tick());
  expect(activePanel().querySelector('footer')!.textContent).toContain(
    'Changes save automatically',
  );
  await click('Setting sources');
  expect(activePanel().textContent).toContain('Saved in Settings');
  await click('Models');
  expect(combo('Transport').textContent).toContain('WebRTC');
  await choose('Transport', 'websocket');
  expect(saves.at(-1)).toEqual(changed({ voice: 'juni', transport: 'websocket' }));
  await choose('Voice provider', 'fake');
  expect(saves.at(-1)).toEqual({ adapter: 'fake' });
  await choose('Voice provider', 'gpt-live');
  expect(saves.at(-1)).toEqual({ adapter: 'gpt-live' });
  await click('Voice & audio');
  expect(combo('Voice').dataset['value']).toBe('juni');
  await click('Reset voice');
  expect(saves.at(-1)).toEqual(changed({ transport: 'websocket' }));
  expect(combo('Voice').dataset['value']).toBe('nuri');
});

test('Models restores the active voice combination and explains how to set up an unavailable provider', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  initial.selected = 'fake';
  initial.adapters[1]!.values.transport = 'websocket';
  initial.callReasoning = { model: 'confirmed-reasoning' };
  const call: NonNullable<CallStatus['call']> = {
    id: 'existing-call',
    conversationId: conversationId(1),
    title: 'Release notes',
    durationSeconds: 30,
    state: 'connecting',
    voice: { adapter: 'gpt-live', transport: 'webrtc', model: 'current-custom' },
  };
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await settings(app);
  expect(activePanel().textContent).toContain(
    'OpenAI GPT-Live · current-custom · WebRTC · Connecting',
  );
  expect(activePanel().textContent).not.toContain('confirmed-reasoning');
  call.state = 'ready';
  await push(() => app.env.tick());
  expect(activePanel().textContent).toContain('Call reasoning · confirmed-reasoning');
  await click('Cancel voice change');
  expect(saves.at(-1)).toEqual({ adapter: 'gpt-live', ...changed({ model: 'current-custom' }) });
  expect(activePanel().textContent).not.toContain('Cancel voice change');

  const unavailable = initial.adapters[1]!;
  unavailable.selectable = false;
  unavailable.issues = ['Set the provider key in the profile.'];
  await push(() => app.status('ready', 'active'));
  expect(activePanel().textContent).toContain('Set the provider key in the profile.');
  await click('Manage voice provider API keys');
  expect(activePanel().textContent).toContain('API keys');
});

function roleSettings(): ModelRoleSettings {
  const dispatcher: ModelConnectionSettings = {
    provider: 'OpenAI',
    model: 'text-default',
    inheritedModel: 'text-default',
    reasoningEffort: 'low',
    inheritedEffort: 'low',
    modelOrigin: 'global',
    effortOrigin: 'global',
    inheritedEffortOrigin: 'global',
    overrides: {},
    choices: [
      {
        model: 'text-default',
        label: 'Text default',
        titleEligible: true,
        efforts: ['low', 'high'],
        defaultEffort: 'medium',
      },
      { model: 'text-other', label: 'Text other', titleEligible: false, efforts: ['xhigh', 'max'] },
    ],
  };
  return {
    dispatcher,
    summary: {
      ...dispatcher,
      model: 'summary-next',
      inheritedModel: 'summary-default',
      modelOrigin: 'browser-settings',
      overrides: { model: 'summary-next', reasoningEffort: 'high' },
      choices: [
        { model: 'summary-default', label: 'Summary default', titleEligible: false },
        {
          model: 'summary-next',
          label: 'Summary next',
          titleEligible: true,
          efforts: ['low', 'high'],
        },
      ],
    },
    typed: { source: 'dispatcher', model: 'text-default' },
    callControl: { source: 'dispatcher', model: 'text-default' },
    summaries: 'model',
    titles: {
      selected: 'text',
      inherited: 'text',
      origin: 'global',
      available: ['text', 'summary'],
      overridden: false,
    },
  };
}

test('model settings preview shared roles and save eligible text, summary and title changes separately', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const roles = roleSettings();
  initial.modelRoles = roles;
  initial.callSummaryModel = 'summary-current';
  initial.typedInput = { direct: true, model: 'text-default' };
  app.ports.api.callStatus = () =>
    Promise.resolve({
      call: {
        id: 'existing-call',
        conversationId: conversationId(1),
        title: 'Release notes',
        durationSeconds: 30,
        state: 'ready',
      },
    });
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  app.ports.api.saveLiveSettings = (input) => {
    const titles = input.modelRoles?.titles;
    if (titles !== undefined) {
      roles.titles = {
        ...roles.titles,
        selected: titles ?? roles.titles.inherited,
        overridden: titles !== null,
      };
    }
    const change = input.modelRoles?.dispatcher;
    if (change) {
      roles.dispatcher = { ...roles.dispatcher!, model: change.model!, overrides: change };
      roles.titles = { ...roles.titles, available: ['summary'] };
    }
    return save(input);
  };
  await settings(app);
  expect(activePanel().textContent).toContain(
    'Also handles tool decisions from the next call. This model setting changes both uses.',
  );
  expect(activePanel().textContent).toContain('Current call summaries use summary-current');
  expect(activePanel().textContent).toContain('Attached files use the text model');
  expect(combo('Text model reasoning effort').textContent).toContain(
    'Inherit Low (Global configuration)',
  );
  await choose('Text model selection', 'text-other');
  expect(activePanel().textContent).toContain('Choose local titles before switching models');
  expect((get('Save text model settings') as HTMLButtonElement).disabled).toBe(true);
  expect(saves).toHaveLength(0);

  await choose('Conversation titles', 'off');
  expect(saves).toHaveLength(0);
  await click('Save title setting');
  expect(saves.at(-1)).toEqual({ modelRoles: { titles: 'off' } });
  await choose('Text model reasoning effort', 'max');
  await click('Save text model settings');
  expect(saves.at(-1)).toEqual({
    modelRoles: { dispatcher: { model: 'text-other', reasoningEffort: 'max' } },
  });
  await click('Reset text model settings');
  expect(saves.at(-1)).toEqual({ modelRoles: { dispatcher: null } });

  await choose('Conversation titles', 'summary');
  await click('Save title setting');
  expect(activePanel().textContent).toContain('Summaries from the next call · future model titles');
  expect((get('Reset summary model settings') as HTMLButtonElement).disabled).toBe(true);
  await choose('Summary model reasoning effort', 'low');
  await click('Save summary model settings');
  expect(saves.at(-1)).toEqual({
    modelRoles: { summary: { model: 'summary-next', reasoningEffort: 'low' } },
  });
  await click('Reset title setting');
  expect(activePanel().textContent).toContain('Using local titles');
  await click('Reset summary model settings');
  expect(saves.at(-1)).toEqual({ modelRoles: { summary: null } });
});

test('model settings explain the default routes without a separate dispatcher or summary', async () => {
  const app = fakes();
  const { initial } = voiceSettings(app);
  const roles: ModelRoleSettings = {
    typed: { source: 'none' },
    callControl: { source: 'voice', model: 'fixture-voice' },
    summaries: 'off',
    titles: {
      selected: 'off',
      inherited: 'off',
      origin: 'defaults',
      overridden: false,
      available: [],
    },
  };
  initial.modelRoles = roles;
  initial.typedInput = { direct: true, problem: 'No text model' };
  app.ports.api.callStatus = () =>
    Promise.resolve({
      call: {
        id: 'existing-call',
        conversationId: conversationId(1),
        title: 'Release notes',
        durationSeconds: 30,
        state: 'ready',
      },
    });
  await settings(app);
  expect(activePanel().textContent).toContain(
    'The voice model also handles tool decisions during calls',
  );
  expect(activePanel().textContent).toContain('No separate text model is configured');
  expect(activePanel().textContent).toContain('No summary model is configured');
  expect(activePanel().textContent).toContain('Configure a text model to send attachments');
  expect(activePanel().textContent).toContain('Built-in default');
  roles.typed = { source: 'live-adapter', model: 'fixture-fallback' };
  roles.summaries = 'local';
  await click('Voice & audio');
  await click('Models');
  expect(activePanel().textContent).toContain('Uses fixture-fallback from the voice adapter');
  expect(activePanel().textContent).toContain('Uses a local summarizer');
});

test('models preserve an unverified endpoint and automatically discover models on opening', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const roles = roleSettings();
  roles.dispatcher = {
    ...roles.dispatcher!,
    provider: 'OpenAI-compatible endpoint',
    choices: [{ model: 'text-default', label: 'Text default', titleEligible: false }],
  };
  roles.callControl = { source: 'voice' };
  roles.summaries = 'off';
  roles.titles = { ...roles.titles, selected: 'summary', available: ['summary'] };
  initial.modelRoles = roles;
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  const reads: (boolean | undefined)[] = [];
  let failed = true;
  app.ports.api.liveSettings = (catalog) => {
    reads.push(catalog);
    if (catalog && failed) return Promise.reject(new Error('Fixture catalog unavailable'));
    return read(catalog);
  };
  await settings(app);
  expect(reads.filter(Boolean)).toHaveLength(1);
  expect(activePanel().textContent).toContain('OpenAI-compatible endpoint');
  expect(activePanel().textContent).toContain(
    'Settings has no verified choices for this model and endpoint',
  );
  expect(activePanel().textContent).toContain('Future model titles');
  expect(named('Save text model settings')).toBeUndefined();
  expect(activePanel().textContent).toContain('Some model lists could not be refreshed');
  failed = false;
  await click('Refresh available models');
  expect(reads.filter(Boolean)).toHaveLength(2);
  expect(activePanel().textContent).not.toContain('Some model lists could not be refreshed');
  expect(saves).toHaveLength(0);
});

test('Models offers checked voice IDs and deliberately saves a custom ID', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  initial.adapters[0]!.descriptor.settings[0] = {
    ...field('model', 'Live model', ['gpt-live-1.1', 'gpt-live-1']),
    customChoice: true,
    description: 'Provider model ID',
  };
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  app.ports.api.saveLiveSettings = () =>
    Promise.reject(new ApiError(400, 'Fixture refused the Live model.'));
  await settings(app);
  expect(activePanel().textContent).toContain('Provider model ID');
  await choose('Live model', 'model:gpt-live-1');
  expect(activePanel().querySelector('[role=alert]')?.textContent).toBe(
    'Fixture refused the Live model.',
  );
  expect(combo('Live model').dataset['value']).toBe('model:gpt-live-1.1');
  app.ports.api.saveLiveSettings = save;
  await choose('Live model', 'model:gpt-live-1');
  expect(saves.at(-1)).toEqual(changed({ model: 'gpt-live-1' }));
  await choose('Live model', 'custom');
  const input = activePanel().querySelector<HTMLInputElement>('form input')!;
  expect(input.value).toBe('');
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'custom-live-id',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Use model');
  expect(saves.at(-1)).toEqual(changed({ model: 'custom-live-id' }));
  await choose('Live model', 'custom');
  expect(activePanel().querySelector<HTMLInputElement>('form input')?.value).toBe('custom-live-id');
});

test('switching between Models and Voice & audio waits for the current save', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  initial.adapters[0]!.descriptor.settings[0] = field('model', 'Live model', [
    'gpt-live-1.1',
    'next-model',
  ]);
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  const pending = Promise.withResolvers<void>();
  app.ports.api.saveLiveSettings = async (input) => {
    await pending.promise;
    return save(input);
  };
  await settings(app);
  await choose('Live model', 'next-model');
  await click('Voice & audio');
  expect(busy(combo('Voice'))).toBe(true);
  await push(() => pending.resolve());
  expect(busy(combo('Voice'))).toBe(false);
  await choose('Voice', 'juni');
  expect(saves).toEqual([
    changed({ model: 'next-model' }),
    changed({ model: 'next-model', voice: 'juni' }),
  ]);
});

test('Settings saves language tags and resets the profile override with the voice page', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const options = ['en', 'de', 'fr'];
  let language: NonNullable<LiveSettings['language']> = { options, overridden: false };
  initial.language = language;
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  app.ports.api.saveLiveSettings = async (input) => {
    if (input.language !== undefined)
      language = {
        options,
        ...(input.language === null ? {} : { value: input.language }),
        overridden: input.language !== null,
      };
    return { ...(await save(input)), language };
  };
  await settings(app);
  await click('Voice & audio');
  expect(combo('Language').textContent).toBe('Provider default');
  await choose('Language', 'tag:de');
  expect(saves.at(-1)).toEqual({ language: 'de' });
  expect(combo('Language').textContent).toBe('German');
  await choose('Language', 'custom');
  const input = activePanel().querySelector<HTMLInputElement>('input[placeholder=de-DE]')!;
  expect(input.value).toBe('');
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'de-AT');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await push(() =>
    input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(saves.at(-1)).toEqual({ language: 'de-AT' });
  expect(activePanel().querySelector<HTMLInputElement>('input[placeholder=de-DE]')!.value).toBe(
    'de-AT',
  );
  await click('Reset voice');
  expect(saves.at(-1)).toEqual({ ...changed({}), language: null });
  expect(combo('Language').textContent).toBe('Provider default');
});

test('Settings displays a profile language outside the suggestions and can restore it', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  initial.language = { value: 'fr', default: 'German (formal)', overridden: true, options: ['fr'] };
  await settings(app);
  await click('Voice & audio');
  await choose('Language', 'default');
  expect(saves.at(-1)).toEqual({ language: null });
});

test('Settings saves the selected language scope, shows its effective source, and inherits after reset', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const preferences: NonNullable<NonNullable<LiveSettings['language']>['preferences']> = {
    global: 'de',
    project: 'fr',
    folderProfile: 'it',
  };
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  const language = (): NonNullable<LiveSettings['language']> => {
    const value = preferences.project ?? preferences.folderProfile ?? preferences.global;
    return {
      preferences: { ...preferences },
      ...(value ? { value } : {}),
      origin: preferences.project
        ? 'project-settings'
        : preferences.folderProfile
          ? 'browser-settings'
          : 'global-settings',
      options: ['de', 'fr', 'it'],
      overridden: preferences.folderProfile !== undefined,
    };
  };
  initial.language = language();
  app.ports.api.saveLiveSettings = async (input) => {
    if (input.scope && input.language !== undefined) preferences[input.scope] = input.language;
    if (!input.scope && input.language === null) delete preferences.folderProfile;
    return { ...(await save(input)), language: language() };
  };
  await settings(app);
  await click('Voice & audio');
  expect(combo('Apply language to').textContent).toBe('This trusted folder');
  expect(activePanel().textContent).toContain('Project folder:');
  expect(activePanel().textContent).toContain('Next call: French (Project settings)');
  await choose('Language', 'default');
  expect(saves.at(-1)).toEqual({ scope: 'project', language: null });
  expect(activePanel().textContent).toContain('Next call: Italian (Folder and profile settings)');
  await choose('Apply language to', 'folderProfile');
  await choose('Language', 'default');
  expect(saves.at(-1)).toEqual({ language: null });
  expect(activePanel().textContent).toContain('Next call: German (Global settings)');
  await choose('Language', 'tag:it');
  expect(saves.at(-1)).toEqual({ scope: 'global', language: 'it' });
});

test('Language shows the installation scope when there is no trusted folder', async () => {
  const app = fakes();
  const { initial } = voiceSettings(app);
  initial.language = { preferences: { global: null }, options: ['de'], overridden: false };
  await settings(app);
  await click('Voice & audio');
  expect(activePanel().textContent).toContain('Language applies to all conversations');
  expect(activePanel().textContent).toContain('Next call: Provider default');
});

test('setting sources show the configured layer, including extension sources', () => {
  expect(settingSource('profile:global:default')).toBe('profile.toml');
  expect(settingSource('profile:project:default')).toBe('Project profile.toml');
  expect(settingSource('unlock:default')).toBe('unlock.toml');
  expect(settingSource('external source')).toBe('external source');
});

test('Settings renders and saves a string field from the Echo adapter descriptor', async () => {
  const value = fakes();
  const { initial, saves } = voiceSettings(value);
  initial.adapters.push({
    descriptor: {
      id: 'echo',
      label: 'Echo extension',
      status: 'stable',
      configVersion: 3,
      settings: [{ key: 'echoLabel', label: 'Echo label', kind: 'string', writable: 'browser' }],
    },
    values: { echoLabel: 'initial' },
    defaults: { echoLabel: 'initial' },
    overrides: {},
    origins: { echoLabel: 'global' },
    issues: [],
    selectable: true,
  });
  await settings(value);
  await choose('Voice provider', 'echo');
  expect(saves.at(-1)).toEqual({ adapter: 'echo' });
  await click('Voice & audio');
  const control = activePanel().querySelector<HTMLInputElement>('input[type=text]')!;
  expect(control.closest('label')?.textContent).toContain('Echo label');
  expect(control.value).toBe('initial');
  await act(async () => {
    control.focus();
    control.value = 'saved';
    control.blur();
    await Promise.resolve();
  });
  await settle();
  expect(saves.at(-1)).toEqual({
    adapters: { echo: { configVersion: 3, values: { echoLabel: 'saved' } } },
  });
});

test('Settings explains load failures, retains the old choice on failed writes and disables controls while saving', async () => {
  const value = fakes();
  const { initial } = voiceSettings(value);
  const load = value.ports.api.liveSettings.bind(value.ports.api);
  value.ports.api.liveSettings = () => Promise.reject(new Error('offline'));
  await settings(value);
  expect(page()).toContain('Settings could not be loaded');
  value.ports.api.liveSettings = load;
  await click('Try again');
  await click('Voice & audio');
  value.ports.api.saveLiveSettings = () => Promise.reject(new Error('offline'));
  await choose('Voice', 'juni');
  expect(combo('Voice').dataset['value']).toBe('nuri');
  expect(activePanel().textContent).toContain('Settings could not be saved');
  let resolve: (value: import('@ovh/core/contracts').LiveSettings) => void = () => {};
  value.ports.api.saveLiveSettings = () =>
    new Promise((done) => {
      resolve = done;
    });
  await choose('Voice', 'juni');
  expect(activePanel().querySelector('footer')!.textContent).toContain('Saving');
  expect(busy(combo('Voice'))).toBe(true);
  expect(combo('Voice').dataset['value']).toBe('nuri');
  await push(() =>
    resolve({
      ...initial,
      adapters: [
        {
          ...initial.adapters[0]!,
          values: { ...initial.adapters[0]!.values, voice: 'juni' },
          overrides: { voice: 'juni' },
        },
      ],
    }),
  );
  expect(combo('Voice').dataset['value']).toBe('juni');
});

function reasoningFixture(app: Fakes, defaults: AdapterSettingsValues = {}) {
  const { initial, saves } = voiceSettings(app);
  const adapter = initial.adapters[0]!;
  const fields = gptDescriptor.settings.flatMap(({ visibleWhen: _, ...field }) =>
    field.applies === 'next-response' ? [field] : [],
  );
  adapter.descriptor.settings.push(...fields);
  const values = { responsesModel: 'gpt-6-luna', ...defaults };
  Object.assign(adapter.values, values);
  Object.assign(adapter.defaults, values);
  let result: LiveSelectionStatus | undefined;
  let reads = 0;
  let fail = false;
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  const callStatus = () =>
    result
      ? {
          call: result,
          callReasoningApplies: 'next-response' as const,
          ...(result.status === 'applied' ? { callReasoning: { model: result.model } } : {}),
        }
      : {};
  app.ports.api.liveSettings = async () => {
    reads++;
    if (fail) throw new Error('Temporary GET failure');
    return {
      ...(await read()),
      ...callStatus(),
    };
  };
  app.ports.api.saveLiveSettings = async (input) => ({
    ...(await save(input)),
    ...callStatus(),
  });
  return {
    saves,
    reads: () => reads,
    set: (item: LiveSelectionStatus) => {
      result = item;
    },
    fail: (value: boolean) => {
      fail = value;
    },
  };
}

function reasonSelect(label: string) {
  return document.querySelector<HTMLElement>(`[role=dialog] [aria-label="${label}"]`)!;
}

test('the composer shows the server text route and blocks sending when no model is available', async () => {
  const app = fakes();
  reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  const problem = 'Configure a text model for the selected voice adapter.';
  app.ports.api.liveSettings = async () => ({
    ...(await read()),
    typedInput: { direct: false, problem },
  });
  await render(app);
  expect(page()).toContain(problem);
  expect(named('Model and reasoning')).toBeDefined();
  const field = document.querySelector<HTMLTextAreaElement>('textarea')!;
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      'Hello',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect((get('Send') as HTMLButtonElement).disabled).toBe(true);
  await push(() =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(field.value).toBe('Hello');
});

test('the composer shows an explicit dispatcher as a fixed model', async () => {
  const app = fakes();
  reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async () => ({
    ...(await read()),
    typedInput: { direct: false, model: 'dispatcher-fixture' },
  });
  await render(app);
  expect(named('Model and reasoning')).toBeDefined();
  await click('Model and reasoning');
  expect(page()).toContain('dispatcher-fixture');
});

for (const managed of [false, true]) {
  test(`the composer omits agent routes with ${managed ? 'managed access' : 'a direct route'}`, async () => {
    const app = fakes();
    reasoningFixture(app);
    const read = app.ports.api.liveSettings.bind(app.ports.api);
    app.ports.api.liveSettings = async () => ({
      ...(await read()),
      callReasoning: managed
        ? { model: 'call-model' }
        : { model: 'voice-model', usesVoiceModel: true },
      typedInput: { direct: false, model: 'text-dispatcher' },
      agents: [
        { name: 'writer', executionRoute: 'direct_model_api' },
        { name: 'legacy', executionRoute: 'unknown' },
        ...(managed ? [{ name: 'coder', executionRoute: 'agent_managed' as const }] : []),
      ],
    });
    await render(app);
    await click('Start conversation');
    expect(page()).toContain('Text · text-dispatcher');
    await click('Model and reasoning');
    await click('Show call settings');
    expect(page()).toContain(managed ? 'Call reasoning · call-model' : 'Call model · voice-model');
    expect(named('Agent routes')).toBeUndefined();
    expect(document.querySelector('[aria-label="Agent execution routes"]')).toBeNull();
  });
}

test('direct GPT-Live text keeps the reasoning picker available during a call', async () => {
  const app = fakes();
  const f = reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async () => ({
    ...(await read()),
    typedInput: { direct: true, model: 'gpt-6-luna', selectable: true },
  });
  await render(app);
  expect(page()).toContain('GPT-6 Luna');
  expect(named('Model and reasoning')).toBeDefined();
  f.set({
    model: 'gpt-6.1-terra',
    previousModel: 'gpt-6-luna',
    changeId: 'live-switch',
    status: 'pending',
  });
  await click('Start conversation');
  expect(page()).toContain('Switching…');
  await click('Model and reasoning');
  expect(page()).toContain('Applies to the next answer');
});

test('Gemini text works at call startup while the settings refresh is pending', async () => {
  const app = fakes();
  voiceSettings(app);
  const problem = 'Configure a text model for the selected voice adapter.';
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  let reads = 0;
  const gate = Promise.withResolvers<void>();
  app.ports.api.liveSettings = async () => {
    if (reads++ > 0) await gate.promise;
    return {
      ...(await read()),
      selected: 'gemini-live',
      typedInput: { direct: true, problem },
    };
  };
  await render(app);
  expect(page()).toContain(problem);
  try {
    await click('Start conversation');
    expect(reads).toBeGreaterThan(1);
    expect(page()).not.toContain(problem);
    const field = document.querySelector<HTMLTextAreaElement>('textarea')!;
    await push(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field,
        'Hello',
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((get('Send') as HTMLButtonElement).disabled).toBe(false);
  } finally {
    await push(gate.resolve);
  }
});

test('one model icon opens a panel with Call first and Text on a tap, and Call works without a call', async () => {
  const app = fakes();
  reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => ({
    ...(await read(catalog)),
    typedInput: { direct: false, model: 'text-a', selectable: true },
  });
  await render(app);
  expect(get('Model and reasoning').textContent).toContain('Call · GPT-6 Luna');
  await click('Model and reasoning');
  expect(page()).toContain('Applies to the next call');
  expect(named('Show text settings')).toBeDefined();
  await click('Show text settings');
  expect(page()).toContain('Applies to the next message');
  expect(named('Show call settings')).toBeDefined();
});

test('typed text or an attachment on the start page moves the icon to Text, and an empty call keeps an inactive send key', async () => {
  const app = fakes();
  reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => ({
    ...(await read(catalog)),
    typedInput: { direct: true, model: 'text-a', selectable: true },
  });
  await render(app);
  expect(get('Model and reasoning').textContent).toContain('Call · ');
  expect(named('Start call')).toBeDefined();
  await composerText('Hello');
  expect(get('Model and reasoning').textContent).not.toContain('Call · ');
  expect(named('Send')).toBeDefined();
  await composerText('');
  expect(get('Model and reasoning').textContent).toContain('Call · ');
  await push(() => {
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', {
      value: { files: [new File(['x'], 'a.png', { type: 'image/png' })] },
    });
    document.querySelector('textarea')!.dispatchEvent(paste);
  });
  expect(get('Model and reasoning').textContent).not.toContain('Call · ');
  expect(named('Send')).toBeDefined();
  await click('Remove a.png');
  expect(get('Model and reasoning').textContent).toContain('Call · ');
  await click('Start conversation');
  expect(get('Model and reasoning').textContent).toContain('Call · ');
  expect((get('Send') as HTMLButtonElement).disabled).toBe(true);
});

for (const background of ['unchecked', 'summary unavailable', 'other adapter unavailable']) {
  test(`loaded message and call models remain available with a background catalog ${background}`, async () => {
    const app = fakes();
    reasoningFixture(app);
    const read = app.ports.api.liveSettings.bind(app.ports.api);
    app.ports.api.liveSettings = async (catalog) => {
      const settings = structuredClone(await read(false));
      settings.typedInput = { direct: false, model: 'text-default', selectable: true };
      settings.adapters[0]!.catalog = catalog ? 'ready' : 'unchecked';
      settings.adapters[1]!.catalog =
        catalog && background === 'other adapter unavailable' ? 'unavailable' : 'unchecked';
      const roles = roleSettings();
      roles.dispatcher!.catalog = catalog ? 'ready' : 'unchecked';
      roles.summary!.catalog =
        catalog && background === 'summary unavailable' ? 'unavailable' : 'ready';
      settings.modelRoles = roles;
      return settings;
    };
    await render(app);
    await click('Model and reasoning');
    await click('Show text settings');
    expect(reasonSelect('Text model')).toBeDefined();
    expect(page()).not.toContain('Couldn’t load the model list');
    await click('Show call settings');
    expect(reasonSelect('Model').dataset['value']).toBe('model:gpt-6-luna');
    expect(page()).not.toContain(
      'Couldn’t load the model list. Your current choice stays in effect.',
    );
  });
}

test('Calls still offers retry when the selected adapter catalog is unavailable', async () => {
  const app = fakes();
  reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => {
    const settings = structuredClone(await read(false));
    settings.typedInput = { direct: false, model: 'text-default', selectable: true };
    settings.adapters[0]!.catalog = catalog ? 'unavailable' : 'unchecked';
    const roles = roleSettings();
    roles.dispatcher!.catalog = catalog ? 'ready' : 'unchecked';
    settings.modelRoles = roles;
    return settings;
  };
  await render(app);
  await click('Model and reasoning');
  expect(named('Show text settings')).toBeDefined();
  expect(page()).toContain('Couldn’t load the model list. Your current choice stays in effect.');
  expect(named('Try again')).toBeDefined();
});

test('the start page changes the next call model in the shared panel and still starts in one tap', async () => {
  const app = fakes();
  const f = reasoningFixture(app);
  await render(app);
  expect(get('Model and reasoning').textContent).toContain('Call · GPT-6 Luna');
  expect(page()).not.toContain('Next call ·');
  await click('Model and reasoning');
  expect(page()).toContain('Applies to the next call');
  expect(page()).not.toContain('Saved for the voice connection');
  await chooseFrom(reasonSelect('Thinking'), 'high');
  expect(f.saves.at(-1)).toEqual(changed({ responsesEffort: 'high' }));
  await push(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  await click('Start conversation');
  expect(page()).toContain('Listening');
  await click('End call');
  expect(named('Start call')).toBeDefined();
  expect(get('Model and reasoning')).toBeDefined();
});

test('no next call line appears when the connection offers no reasoning settings', async () => {
  const app = fakes();
  await render(app);
  expect(named('Start conversation')).toBeDefined();
  expect(
    [...document.querySelectorAll('button')].some((node) =>
      node.textContent.startsWith('Next call'),
    ),
  ).toBe(false);
});

test('the call composer keeps compatible reasoning model and effort choices separate from text', async () => {
  const app = fakes();
  const f = reasoningFixture(app, { responsesEffort: 'none' });
  await render(app);
  expect(named('Model and reasoning')).toBeDefined();
  await click('Start conversation');
  await click('Model and reasoning');
  expect(page()).toContain('Applies to the next call');
  await chooseFrom(reasonSelect('Model'), 'model:gpt-6.3-astra');
  expect(f.saves.at(-1)).toEqual(
    changed({
      responsesModel: 'gpt-6.3-astra',
      responsesEffort: 'provider-default',
    }),
  );
  await openMenu(reasonSelect('Thinking'));
  await act(() => Bun.sleep(20));
  const options = [...document.querySelectorAll<HTMLElement>('[role=option]')];
  expect(
    options.find((node) => node.dataset['value'] === 'none')?.getAttribute('aria-disabled'),
  ).toBe('true');
  expect(options.some((node) => node.dataset['value'] === 'inherit-profile')).toBe(false);
  expect(page()).not.toContain('Inherit');
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  await settle();
  await chooseFrom(reasonSelect('Model'), 'custom-model');
  const input = document.querySelector<HTMLInputElement>('[role=dialog] input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      'custom-responses',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Use model');
  expect(f.saves.at(-1)?.adapters?.['gpt-live']?.values['responsesModel']).toBe('custom-responses');
  await chooseFrom(reasonSelect('Thinking'), 'high');
  expect(f.saves.at(-1)).toEqual(
    changed({ responsesModel: 'custom-responses', responsesEffort: 'high' }),
  );
});

test('the reasoning picker retries a failed catalog and preserves the current ID after an empty success', async () => {
  const app = fakes();
  const f = reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  const pending = Promise.withResolvers<LiveSettings>();
  const requests: (boolean | undefined)[] = [];
  app.ports.api.liveSettings = async (catalog, refresh) => {
    if (!catalog) return read(false);
    requests.push(refresh);
    if (requests.length === 1) return pending.promise;
    const next = structuredClone(await read(false));
    const adapter = next.adapters.find(({ descriptor }) => descriptor.id === next.selected)!;
    adapter.catalog = 'ready';
    delete adapter.descriptor.settings.find(({ key }) => key === 'responsesModel')!.options;
    return next;
  };
  await render(app);
  await click('Start conversation');
  await click('Model and reasoning');
  expect(page()).toContain('Loading models…');
  await push(() => pending.reject(new Error('Fixture model catalog unavailable')));
  expect(page()).toContain('Couldn’t load the model list. Your current choice stays in effect.');
  await click('Try again');
  expect(requests).toEqual([false, true]);
  expect(page()).toContain('This connection lists no suitable models.');
  expect(page()).not.toContain(
    'Couldn’t load the model list. Your current choice stays in effect.',
  );
  expect(reasonSelect('Model').dataset['value']).toBe('model:gpt-6-luna');
  expect(f.saves).toHaveLength(0);
});

test('reasoning settings describe the next answer after a late rejection and the next call for staged voice', async () => {
  const app = fakes();
  const f = reasoningFixture(app);
  f.set({ changeId: 'reasoning-test', model: 'gpt-6.1-terra', status: 'rejected' });
  let applies: LiveSettings['callReasoningApplies'] = 'next-response';
  const load = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => ({
    ...(await load(catalog)),
    callReasoningApplies: applies!,
  });
  await settings(app);
  expect(activePanel().textContent).toContain('The current reasoning model is unconfirmed.');
  expect(activePanel().textContent).toContain(
    'Supported changes apply to the next answer after the provider confirms.',
  );
  expect(activePanel().querySelector('[aria-label="Applies to"]')).toBeNull();
  f.set({ changeId: 'staged-test', model: 'gpt-6.3-astra', status: 'next-call' });
  await click('Voice & audio');
  await click('Models');
  expect(activePanel().textContent).toContain('The saved setting applies from the next call.');
  expect(activePanel().textContent).toContain(
    'Choose another model or effort to try during this call.',
  );
  expect(activePanel().textContent).not.toContain('Supported changes apply to the next answer');
  expect(activePanel().querySelector('[aria-label="Applies to"]')).toBeNull();
  f.set({ changeId: 'applied-test', model: 'gpt-6.1-terra', status: 'applied' });
  applies = 'next-call';
  await click('Voice & audio');
  await click('Models');
  expect(activePanel().textContent).toContain('Changes apply when you start the next call.');
});

test.each([false, true])(
  'the call picker keeps a deferred choice separate from the current model (confirmed=%p)',
  async (confirmed) => {
    const app = fakes();
    const model = 'gpt-6.3-astra';
    const f = reasoningFixture(app, { responsesModel: model, responsesEffort: 'provider-default' });
    f.set({ changeId: 'staged-test', model, status: 'next-call' });
    const load = app.ports.api.liveSettings.bind(app.ports.api);
    app.ports.api.liveSettings = async (catalog) => ({
      ...(await load(catalog)),
      typedInput: { direct: true, model: 'gpt-6-luna', selectable: true },
      ...(confirmed ? { callReasoning: { model, selectable: true } } : {}),
    });
    await render(app);
    await click('Start conversation');
    const trigger = get('Model and reasoning');
    expect(trigger.textContent?.trim()).toBe(
      confirmed ? 'Call · GPT-6.3 Astra' : 'Call · Unconfirmed',
    );
    await click('Model and reasoning');
    const popup = reasonSelect('Thinking').closest('[role=dialog]')!;
    expect(popup.textContent).toContain('Applies to the next call');
    expect(page()).toContain('The saved setting applies from the next call.');
    expect(popup.textContent).not.toContain('Supported changes apply to the next answer');
    await chooseFrom(reasonSelect('Thinking'), 'high');
    expect(f.saves.at(-1)).toEqual(changed({ responsesEffort: 'high' }));
  },
);

test('the call picker follows the provider status from its event and after a reconnect, without polling', async () => {
  const app = fakes();
  const f = reasoningFixture(app);
  const change = {
    model: 'gpt-6.1-terra',
    changeId: 'reasoning-test',
    reasoningEffort: 'high',
    status: 'pending',
  } as const;
  f.set(change);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => ({
    ...(await read(catalog)),
    typedInput: { direct: true, model: 'gpt-6-luna', selectable: true },
  });
  await render(app);
  await click('Start conversation');
  expect(page()).toContain('Switching…');
  await click('Model and reasoning');
  expect(page()).toContain('Applies to the next answer');
  let seq = 500;
  const announce = () =>
    push(() => app.events().event({ ...record({}), type: 'config.changed', seq: seq++ }));
  f.fail(true);
  await announce();
  // A failed read keeps what is shown.
  expect(page()).toContain('Switching…');
  f.fail(false);
  f.set({ ...change, status: 'applied' });
  await announce();
  expect(page()).not.toContain('Switching…');
  expect(get('Model and reasoning').textContent).toContain('Call · GPT-6.1 Terra · High');
  f.set({
    ...change,
    status: 'rejected',
    message: 'Fixture rejected the model.',
    previousModel: 'gpt-6-luna',
  });
  await announce();
  expect(page()).toContain('OpenAI rejected the change: Fixture rejected the model.');
  expect(page()).toContain('This call keeps GPT-6 Luna.');
  f.set({ ...change, status: 'rejected', message: 'Fixture validation failed.' });
  await push(() => app.events().reconnected?.());
  expect(page()).toContain('The current reasoning model is unconfirmed.');
  f.set({ ...change, status: 'next-call' });
  await push(() => app.events().reconnected?.());
  expect(page()).toContain('The saved setting applies from the next call.');
  f.set({ ...change, status: 'pending' });
  await push(() => app.events().reconnected?.());
  const reads = f.reads();
  await push(() => app.env.tick());
  expect(f.reads()).toBe(reads);
});

test('Back closes a confirmation, a dialog and a menu', async () => {
  const value = fakes();
  value.auth = 'signed-in';
  await settings(value);
  await click('Approvals');
  await click('Approve automatically');
  expect(named('Turn on automatic approval')).toBeDefined();
  await push(() => value.env.route.dismiss());
  expect(named('Turn on automatic approval')).toBeUndefined();
  expect(get('Ask first (recommended)').getAttribute('aria-checked')).toBe('true');
});

test('Back closes a menu that is open over the conversation', async () => {
  const value = fakes();
  value.env.queries.add(narrowQuery);
  await render(value);
  await openMenu(get('More'));
  expect(document.querySelector('[role=menu]')).not.toBeNull();
  await push(() => value.env.route.dismiss());
  expect(document.querySelector('[role=menu]')).toBeNull();
});

test('automatic approval stays unselected until the focused Cancel confirmation is accepted', async () => {
  const value = fakes();
  value.auth = 'signed-in';
  const modes: string[] = [];
  value.ports.api.setApprovalMode = (mode) => {
    modes.push(mode);
    return Promise.resolve();
  };
  await settings(value);
  await click('Approvals');
  expect(get('Ask first (recommended)').getAttribute('aria-checked')).toBe('true');
  await click('Approve automatically');
  expect(document.activeElement).toBe(get('Cancel'));
  expect(get('Approve automatically').getAttribute('aria-checked')).toBe('false');
  expect(modes).toEqual([]);
  await click('Cancel');
  expect(get('Ask first (recommended)').getAttribute('aria-checked')).toBe('true');
  await click('Approve automatically');
  await click('Turn on automatic approval');
  expect(modes).toEqual(['auto']);
  expect(get('Approve automatically').getAttribute('aria-checked')).toBe('true');
  expect(activePanel().textContent).toContain('Automatic approval is on');
  await click('Ask first (recommended)');
  expect(modes).toEqual(['auto', 'ask']);
  value.ports.api.setApprovalMode = () => Promise.reject(new Error('offline'));
  await click('Approve automatically');
  await click('Turn on automatic approval');
  expect(page()).toContain('Approval mode could not be saved');
  expect(get('Ask first (recommended)').getAttribute('aria-checked')).toBe('true');
  await click('Cancel');
});

test('Sounds saves choices and switch changes immediately, previews one clip at a time and restores profile defaults', async () => {
  const value = fakes();
  const initial = await value.ports.api.earconSettings();
  const profile = { ...initial.defaults.assets, ready: 'profile' as const };
  const profilePreviews = { ...initial.profilePreviews, ready: '/earcons/custom/fixture.wav' };
  value.ports.api.earconSettings = () =>
    Promise.resolve({
      ...initial,
      values: { enabled: true, assets: profile },
      defaults: { enabled: true, assets: profile },
      profilePreviews,
    });
  const saves: import('@ovh/core/contracts').EarconSettingsInput[] = [];
  value.ports.api.saveEarconSettings = (overrides) => {
    saves.push(overrides);
    return Promise.resolve({
      ...initial,
      defaults: { enabled: true, assets: profile },
      values: { enabled: overrides.enabled ?? true, assets: { ...profile, ...overrides.assets } },
      overrides,
      profilePreviews,
    });
  };
  await settings(value);
  await click('Voice & audio');
  for (const label of [
    'Call connecting',
    'Call started',
    'Call ended',
    'Connection lost',
    'Connection restored',
    'Standby',
    'Wake',
  ])
    expect(document.querySelector(`[aria-label="${label}"]`)).not.toBeNull();
  await click('Preview call started');
  expect(value.env.sounds.at(-1)?.path).toBe('/earcons/custom/fixture.wav');
  await click('Stop preview of call started');
  expect(value.env.sounds.at(-1)?.stopped).toBe(true);
  await click('Preview call started');
  const previous = value.env.sounds.at(-1)!;
  await click('Preview connection lost');
  expect(previous.stopped).toBe(true);
  await push(() => previous.ended());
  expect(named('Stop preview of connection lost')).toBeDefined();
  await push(() => value.env.sounds.at(-1)!.ended());
  expect(named('Stop preview of connection lost')).toBeUndefined();
  value.env.failSound = true;
  await click('Preview call started');
  expect(activePanel().textContent).toContain('Preview could not be played');
  value.env.failSound = false;
  await choose('Call started', 'stock');
  expect(saves.at(-1)).toEqual({ assets: { ready: 'stock' } });
  await click('Preview call started');
  expect(value.env.sounds.at(-1)?.path).toBe('/earcons/ready.wav');
  await choose('Call started', 'off');
  expect((get('Preview call started') as HTMLButtonElement).disabled).toBe(true);
  await choose('Call started', 'profile');
  expect(saves.at(-1)).toEqual({});
  await click('Play sounds during calls');
  expect(saves.at(-1)).toEqual({ enabled: false });
  expect(busy(combo('Call started'))).toBe(true);
  await click('Reset sounds');
  expect(saves.at(-1)).toEqual({});
  expect(get('Play sounds during calls').getAttribute('aria-checked')).toBe('true');
  value.ports.api.saveEarconSettings = () => Promise.reject(new Error('offline'));
  await choose('Call started', 'stock');
  expect(combo('Call started').dataset['value']).toBe('profile');
  expect(activePanel().textContent).toContain('Sounds could not be saved');
  await click('Preview call started');
  await click('Models');
  expect(value.env.sounds.at(-1)?.stopped).toBe(true);
  await click('Voice & audio');
  await click('Preview call started');
  await click('Back to app');
  expect(value.env.sounds.at(-1)?.stopped).toBe(true);
});

for (const narrow of [false, true]) {
  test(`Settings returns focus to ${narrow ? 'the navigation button' : 'its trigger'} after closing`, async () => {
    await render(fakes(narrow ? [narrowQuery] : []));
    if (narrow) await click('Show conversations');
    await openMenu(get('Settings'));
    await click('Voice and preferences');
    await click(narrow ? 'Back' : 'Back to app');
    expect(document.activeElement).toBe(get(narrow ? 'Show conversations' : 'Settings'));
  });
}

test('adapter-reported choices render a current profile value outside the catalog', async () => {
  const value = fakes();
  const { initial, saves } = voiceSettings(value);
  const adapter = initial.adapters[0]!;
  adapter.values.model = adapter.defaults.model = 'future-model';
  adapter.values.voice = adapter.defaults.voice = 'future-voice';
  adapter.descriptor.settings[0] = field('model', 'Live model', [
    'future-next',
    'future-alternate',
  ]);
  await settings(value);
  expect(combo('Live model').textContent).toContain('future-model');
  await click('Voice & audio');
  expect(combo('Voice').textContent).toContain('future-voice');
  await click('Models');
  await choose('Live model', 'future-next');
  expect(saves.at(-1)).toEqual(changed({ model: 'future-next' }));
});

test('descriptor renders conditional choices, integers, text and switches and preserves hidden values', async () => {
  const value = fakes();
  const { initial, saves } = voiceSettings(value);
  const adapter = initial.adapters[0]!;
  adapter.descriptor.settings.push(
    field('interruptionSource', 'Detection', ['provider', 'local']),
    {
      ...field('endSensitivity', 'End sensitivity', ['high', 'low']),
      visibleWhen: { key: 'interruptionSource', value: 'provider' },
      group: 'detection',
    },
    {
      key: 'prefix',
      label: 'Prefix padding',
      kind: 'integer',
      writable: 'browser',
      minimum: 0,
      unit: 'ms',
    },
    {
      key: 'text',
      label: 'Example text',
      kind: 'string',
      writable: 'browser',
      description: 'Text help',
    },
    {
      key: 'toggle',
      label: 'Example switch',
      kind: 'boolean',
      writable: 'browser',
      description: 'Switch help',
    },
    {
      key: 'cost',
      group: 'limits',
      label: 'Live cost limit',
      kind: 'number',
      writable: 'browser',
      minimum: 0,
      unlimitedAtZero: true,
      description: 'Restarting the server resets the total.',
    },
  );
  adapter.descriptor.settings.push({
    key: 'time',
    label: 'Voice time budget',
    kind: 'integer',
    writable: 'browser',
    group: 'limits',
    minimum: 0,
    displayScale: 60,
    unit: 'min',
    unlimitedAtZero: true,
  });
  for (const fields of [adapter.defaults, adapter.values])
    Object.assign(fields, {
      interruptionSource: 'provider',
      endSensitivity: 'high',
      prefix: 10,
      cost: 0,
    });
  await settings(value);
  await click('Voice & audio');
  await choose('End sensitivity', 'low');
  expect(saves.at(-1)).toEqual(changed({ endSensitivity: 'low' }));
  await choose('Detection', 'local');
  expect(saves.at(-1)).toEqual(changed({ endSensitivity: 'low', interruptionSource: 'local' }));
  expect(activePanel().textContent).not.toContain('End sensitivity');
  await choose('Detection', 'provider');
  expect(combo('End sensitivity').dataset['value']).toBe('low');
  const [prefix, text, toggle] = activePanel().querySelectorAll<HTMLInputElement>('input');
  expect(prefix!.value).toBe('10');
  expect(text!.type).toBe('text');
  await push(() => toggle!.click());
  expect(saves.at(-1)).toEqual(changed({ endSensitivity: 'low', toggle: true }));
  const saveInput = async (label: string, value: string) => {
    const input = [...activePanel().querySelectorAll<HTMLInputElement>('input')].find((control) =>
      control.closest('label')?.textContent?.startsWith(label),
    )!;
    await push(() => {
      input.focus();
      input.value = value;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
  };
  await saveInput('Prefix padding', '200');
  expect(saves.at(-1)?.adapters?.['gpt-live']?.values.prefix).toBe(200);
  await saveInput('Example text', 'new text');
  expect(saves.at(-1)?.adapters?.['gpt-live']?.values.text).toBe('new text');
  const voicePage = activePanel().textContent;
  expect(voicePage.indexOf('Voice')).toBeLessThan(voicePage.indexOf('Turn detection'));
  expect(voicePage).not.toContain('Live cost limit');
  await click('Models');
  expect(activePanel().textContent).toContain('Restarting the server resets the total.');
  expect(activePanel().querySelector('input[placeholder=Unlimited]')).toBeDefined();
  await saveInput('Live cost limit', '0.5');
  expect(saves.at(-1)?.adapters?.['gpt-live']?.values.cost).toBe(0.5);
  await saveInput('Live cost limit', '');
  expect(saves.at(-1)?.adapters?.['gpt-live']?.values.cost).toBeUndefined();
  const count = saves.length;
  await saveInput('Live cost limit', '-0.5');
  expect(saves).toHaveLength(count);
  await saveInput('Voice time budget', '2.5');
  expect(saves.at(-1)?.adapters?.['gpt-live']?.values.time).toBe(150);
  const panel = activePanel().textContent;
  expect(panel.indexOf('Live model')).toBeLessThan(panel.indexOf('Limits'));
  expect(panel).not.toContain('Turn detection');
});

test('Device settings keep test recording local and let the user disable the screen lock', async () => {
  const value = fakes();
  window.history.replaceState(null, '', '/?calltest');
  try {
    value.ports.device = browserPorts().device!;
  } finally {
    window.history.replaceState(null, '', '/');
  }
  const mobile = value.ports.device.mobile;
  Object.defineProperty(mobile, 'canWake', { value: true });
  await settings(value);
  await click('Device');
  const wake = document.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  expect(wake.closest('label')?.textContent).toContain('Keep screen awake during calls');
  await push(() => wake.click());
  expect(value.env.stored('ovh.keepAwake')).toBe('true');
  await click('Start recording');
  await click('Mark before leaving');
  await click('Stop recording');
  const log = document.querySelector<HTMLTextAreaElement>('[aria-label="Call test events"]')!;
  expect(log.value).toContain('about to lock or switch');
  await click('Clear');
  expect(document.querySelector('[aria-label="Call test events"]')).toBeNull();
});

test('Device settings recover microphone access and keep the selection in this browser', async () => {
  const app = fakes();
  let devices: MediaDeviceInfo[] | undefined;
  const watchers = new Set<() => void>();
  let completePermission: (devices: MediaDeviceInfo[]) => void = () => {};
  let denyPermission: (reason: Error) => void = () => {};
  app.env.store(microphoneKey, 'headset');
  app.env.microphones = {
    list: () => (devices ? Promise.resolve(devices) : Promise.reject(new Error('No device list'))),
    allow: () =>
      new Promise((resolve, reject) => {
        completePermission = resolve;
        denyPermission = reject;
      }),
    watch: (changed) => {
      watchers.add(changed);
      return () => watchers.delete(changed);
    },
  };
  await settings(app);
  await click('Device');
  expect(combo('Microphone').textContent).toBe('Saved microphone');
  expect(activePanel().textContent).toContain('Microphones could not be listed.');
  await click('Allow microphone access');
  expect((get('Waiting for access…') as HTMLButtonElement).disabled).toBe(true);
  await push(() => denyPermission(new Error('Denied')));
  expect(activePanel().textContent).toContain('Check your browser permissions and try again.');
  await click('Allow microphone access');
  devices = [
    { deviceId: 'headset', label: 'Headset' },
    { deviceId: 'usb', label: '' },
  ] as MediaDeviceInfo[];
  await push(() => completePermission(devices!));
  expect(combo('Microphone').textContent).toBe('Headset');
  await choose('Microphone', 'device:usb');
  expect(combo('Microphone').textContent).toBe('Microphone 2');
  expect(app.env.stored(microphoneKey)).toBe('usb');
  devices = devices.slice(0, 1);
  await push(() => watchers.forEach((watch) => watch()));
  expect(combo('Microphone').textContent).toBe('Saved microphone unavailable');
  expect(activePanel().textContent).toContain('The next call uses the system default if');
  await choose('Microphone', 'default');
  expect(combo('Microphone').textContent).toBe('System default');
  expect(app.env.stored(microphoneKey)).toBe('');
});

test('the shipped call reads the microphone saved by this browser', async () => {
  const context = spyOn(deviceEnvironment, 'context').mockReturnValue({
    state: 'running',
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
  } as unknown as AudioContext);
  const capture = spyOn(deviceEnvironment, 'microphone').mockRejectedValue(
    new DOMException('Denied', 'NotAllowedError'),
  );
  const ports = browserPorts();
  const call = ports.createCall(() => {});
  try {
    ports.env.store(microphoneKey, 'headset');
    call.start(() => Promise.resolve());
    await settle();
    expect(capture).toHaveBeenCalledWith('headset');
    call.finish();
    await settle();
  } finally {
    window.localStorage.removeItem(microphoneKey);
    capture.mockRestore();
    context.mockRestore();
  }
});

test('hangup keeps the End label while connecting, paused and recovering', async () => {
  const app = fakes();
  const make = app.ports.createCall;
  let update!: Parameters<typeof make>[0];
  app.ports.createCall = (changed) => {
    update = changed;
    return make(changed);
  };
  await render(app);
  await click('Start conversation');
  const states = [
    { phase: 'starting', status: 'connecting' },
    { phase: 'starting', status: 'reload_resume', audioInterrupted: true },
    { phase: 'active', status: 'interrupted', audioInterrupted: true },
    { phase: 'reconnecting', status: 'reconnecting' },
    { phase: 'active', status: 'listening' },
  ] as const;
  for (const state of states) {
    await push(() => update(state));
    expect(dockAction('End call')?.textContent).toBe('End');
    expect(dockAction('Cancel')).toBeUndefined();
  }
});

test('call audio recovery remains a separate tap from starting or ending the call', async () => {
  const value = fakes();
  let resumed = 0;
  const make = value.ports.createCall;
  let update!: Parameters<typeof make>[0];
  value.ports.createCall = (changed) => {
    update = changed;
    return {
      ...make(changed),
      resumeAudio: () => {
        resumed++;
      },
    };
  };
  await render(value);
  await click('Start conversation');
  await push(() =>
    update({ phase: 'active', status: 'interrupted', audioInterrupted: true, muted: true }),
  );
  expect(page()).toContain('Audio paused. Tap to resume your call.');
  expect(get('Unmute microphone').getAttribute('aria-pressed')).toBe('true');
  await click('Resume audio');
  expect(resumed).toBe(1);
  await push(() =>
    update({ phase: 'active', status: 'audio_resume_failed', audioInterrupted: true }),
  );
  expect(page()).toContain('Audio could not resume.');
  // The system took the microphone, so its key does not look live.
  expect((get('Mute microphone') as HTMLButtonElement).disabled).toBe(true);
  await push(() => update({ phase: 'active', status: 'active' }));
  expect(named('Resume audio')).toBeUndefined();
});

const disconnectedCall = {
  id: 'reloading-call',
  conversationId: conversationId(1),
  title: 'Sample call',
  state: 'disconnected',
  durationSeconds: 30,
} satisfies NonNullable<CallStatus['call']>;

function awaitingReload() {
  const app = fakes([narrowQuery]);
  app.env.route.replace(`/c/${conversationId(1)}`);
  const make = app.ports.createCall;
  let update!: Parameters<typeof make>[0];
  app.ports.createCall = (changed) => {
    update = changed;
    return {
      ...make(changed),
      expireReload: () => update({ phase: 'idle', status: 'resume_expired' }),
    };
  };
  return {
    app,
    show: () =>
      push(() => update({ phase: 'starting', status: 'reload_resume', audioInterrupted: true })),
  };
}

test('the reload prompt waits for call status and uses the remaining time from the server', async () => {
  const { app, show } = awaitingReload();
  const initial = Promise.withResolvers<CallStatus>();
  const later = app.env.later;
  let expire: (() => void) | undefined;
  app.env.later = (work, delay) => {
    if (!delay) return later(work, delay);
    expire = work;
    return () => {
      expire = undefined;
    };
  };
  const timers = spyOn(app.env, 'later');
  app.ports.api.callStatus = () => initial.promise;
  await render(app);
  await show();
  expect(named('Resume audio')).toBeDefined();
  expect(timers.mock.calls.some(([, delay]) => delay !== undefined && delay > 0)).toBe(false);

  await push(() => initial.resolve({ call: disconnectedCall }));
  expect(named('Resume audio')).toBeDefined();
  expect(dock().querySelector('[role=timer]')).toBeNull();
  expect(timers.mock.calls.some(([, delay]) => delay !== undefined && delay > 0)).toBe(false);

  app.ports.api.callStatus = () =>
    Promise.resolve({ call: { ...disconnectedCall, reloadRemainingMs: 4000 } });
  await push(app.env.refreshPage);
  expect(
    timers.mock.calls.some(([, delay]) => delay !== undefined && delay > 3000 && delay <= 4000),
  ).toBe(true);
  expect(dock().querySelector('[role=timer]')?.textContent).toBe('0:04 left');
  await push(() => expire!());
  expect(document.querySelector('[role=log]')?.textContent).toContain(
    'The call ended. Start a new call to continue.',
  );
  expect(dock()).toBeNull();
  expect(named('Start call')).toBeDefined();
  expect(named('Resume audio')).toBeUndefined();
});

test.each([
  ['the call is gone', null],
  ['no time is left', { ...disconnectedCall, reloadRemainingMs: 0 }],
] as const)('the reload prompt expires immediately when %s', async (_label, call) => {
  const { app, show } = awaitingReload();
  const timers = spyOn(app.env, 'later');
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  await show();
  expect(page()).toContain('The call ended. Start a new call to continue.');
  expect(named('Resume audio')).toBeUndefined();
  expect(timers.mock.calls.some(([, delay]) => delay !== undefined && delay > 0)).toBe(false);
});

test('the sound key turns the output off and on without touching the microphone or audio recovery', async () => {
  const value = fakes();
  let resumed = 0;
  const make = value.ports.createCall;
  let update!: Parameters<typeof make>[0];
  value.ports.createCall = (changed) => {
    update = changed;
    return {
      ...make(changed),
      resumeAudio: () => {
        resumed++;
      },
    };
  };
  await render(value);
  await click('Start conversation');
  await push(() => update({ phase: 'active', status: 'active' }));
  expect(get('Turn sound off').getAttribute('aria-pressed')).toBe('false');
  expect(named('Resume audio')).toBeUndefined();
  await click('Turn sound off');
  expect(value.log).toContain('sound off true');
  expect(value.log).not.toContain('mute true');
  await push(() => update({ phase: 'active', status: 'active', soundOff: true }));
  expect(get('Turn sound on').getAttribute('aria-pressed')).toBe('true');
  expect(page()).toContain('Sound off');
  expect(get('Mute microphone').getAttribute('aria-pressed')).toBe('false');
  await push(() =>
    update({ phase: 'active', status: 'interrupted', audioInterrupted: true, soundOff: true }),
  );
  expect(get('Turn sound on')).toBeDefined();
  await click('Resume audio');
  expect(resumed).toBe(1);
  expect(value.log).not.toContain('sound off false');
  await push(() => update({ phase: 'active', status: 'active', soundOff: true }));
  await click('Turn sound on');
  expect(value.log).toContain('sound off false');
});

test('settings keep a slim call line, audio recovery and the way back to the call', async () => {
  const app = fakes();
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  const make = app.ports.createCall;
  let update!: Parameters<typeof make>[0];
  let resumed = 0;
  app.ports.createCall = (changed) => {
    update = changed;
    return {
      ...make(changed),
      resumeAudio: () => {
        resumed++;
      },
    };
  };
  await render(app);
  await click('Start conversation');
  await push(() => update({ phase: 'active', status: 'interrupted', audioInterrupted: true }));
  await push(() => app.env.route.go('/settings/api-keys'));
  // Before the server reports the call, settings offer the way back and the way out.
  expect(page()).toContain('Call in progress');
  expect(dock()).toBeNull();
  await click('Resume audio');
  expect(resumed).toBe(1);
  await click('Go to call');
  expect(app.env.route.path()).toBe(`/c/${conversationId(1)}`);
  await push(() => app.env.route.go('/settings/api-keys'));
  call = {
    id: 'local',
    conversationId: conversationId(1),
    title: 'Release notes',
    state: 'ready',
    durationSeconds: 10,
  };
  await push(app.env.tick);
  expect(document.querySelector('section[aria-label="Current call"]')!.textContent).toContain(
    'Call in progress',
  );
  await click('End call');
  expect(app.log.filter((line) => line === 'finish')).toHaveLength(1);
});

test('settings can end a call that the server has not reported yet', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => app.env.route.go('/settings/api-keys'));
  await click('End call');
  expect(app.log.filter((line) => line === 'finish')).toHaveLength(1);
});

test.each([false, true])(
  'hangup before the first status response after reload (settings=%s)',
  async (settings) => {
    const { app, show } = awaitingReload();
    const initial = Promise.withResolvers<CallStatus>();
    app.ports.api.callStatus = () => initial.promise;
    const make = app.ports.createCall;
    app.ports.createCall = (changed) => ({
      ...make(changed),
      finish: () => app.status('ended', 'idle'),
    });
    await render(app);
    await show();
    if (settings) await push(() => app.env.route.go('/settings/api-keys'));
    await click('End call');
    // The first status can overtake the hang-up and still list the call.
    app.ports.api.callStatus = () => Promise.reject(new Error('Offline'));
    await push(() => initial.resolve({ call: disconnectedCall }));
    expect(page()).toContain('Call ended in this browser. Server status unavailable.');
    expect(page()).not.toContain('Elsewhere');
    expect(named('End call')).toBeUndefined();
    app.ports.api.callStatus = () => Promise.resolve({ call: null });
    await click('Try again');
    expect(page()).not.toContain('Call ended in this browser.');
  },
);

test('a status read that overtakes the hang-up does not bring the call bar back', async () => {
  const app = fakes();
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'local-call',
    conversationId: conversationId(1),
    title: 'Import test',
    state: 'ready',
    durationSeconds: 30,
  };
  await push(app.env.tick);
  const timers: (() => void)[] = [];
  app.env.later = (work) => {
    timers.push(work);
    return () => {};
  };
  // The server has not seen the hang-up when this read reaches it.
  await click('End call');
  expect(page()).not.toContain('Call in progress');
  expect(named('End call')).toBeUndefined();
  call = null;
  await push(() => timers.splice(0).forEach((work) => work()));
  expect(page()).not.toContain('Call in progress');
  expect(page()).not.toContain('Call ended in this browser.');
});

test.each(['ended', 'call_ended'])(
  'a call that ends with %s outside the dock takes the call bar away at once',
  async (status) => {
    const app = fakes();
    let call: CallStatus['call'] = null;
    let over = false;
    const later = Promise.withResolvers<CallStatus>();
    app.ports.api.callStatus = () => (over ? later.promise : Promise.resolve({ call }));
    await render(app);
    await click('Start conversation');
    call = {
      id: 'local-call',
      conversationId: conversationId(1),
      title: 'Import test',
      state: 'ready',
      durationSeconds: 30,
    };
    await push(app.env.tick);
    expect(dock()).toBeDefined();
    // The server has not answered again when the page hears that the call is over.
    over = true;
    await push(() => app.status(status, 'idle'));
    expect(page()).not.toContain('Call status unavailable');
    expect(named('End call')).toBeUndefined();
    expect(named('Start call')).toBeDefined();
  },
);

test('a voice hang-up before the first status response keeps the call bar away', async () => {
  const app = fakes();
  const first = Promise.withResolvers<CallStatus>();
  app.ports.api.callStatus = () => first.promise;
  await render(app);
  await click('Start conversation');
  app.env.later = () => () => {};
  await push(() => app.status('call_ended', 'idle'));
  await push(() =>
    first.resolve({
      call: {
        id: 'local-call',
        conversationId: conversationId(1),
        title: 'Import test',
        state: 'ready',
        durationSeconds: 30,
      },
    }),
  );
  expect(named('End call')).toBeUndefined();
  expect(page()).not.toContain('Call in progress');
});

test('the dock leads to waiting requests from a conversation that is not the call', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await push(() => app.events().event(record(permission())));
  await click('New conversation');
  expect(dock().textContent).toContain('Your call is in another conversation');
  expect(dock().textContent).toContain('Waiting for approval');
  await click('Waiting for approval');
  // The call's conversation opens and its open requests are listed.
  expect(page()).not.toContain('Your call is in another conversation');
  expect(document.querySelector('aside[aria-label="Tasks"]')?.textContent).toContain(
    'Run a command?',
  );
});

test('browser ports show test controls on iPhone or by request and report the launch mode', () => {
  const desktop = browserPorts();
  expect(desktop.device).toBeUndefined();
  window.history.replaceState(null, '', '/?calltest');
  const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  try {
    const tab = browserPorts();
    tab.device!.diagnostics.start();
    expect(tab.device!.diagnostics.snapshot()).toContain('browser tab');
    const stop = tab.createCall(() => {}).watch!();
    stop();
    tab.env.store('ovh.keepAwake', 'true');
    window.history.replaceState(null, '', '/');
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'iPhone test' });
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    const installed = browserPorts();
    installed.device!.diagnostics.start();
    expect(installed.device!.diagnostics.snapshot()).toContain('Home Screen app');
    expect(installed.device!.mobile.keepAwake()).toBe(true);
  } finally {
    if (userAgent) Object.defineProperty(navigator, 'userAgent', userAgent);
    else Reflect.deleteProperty(navigator, 'userAgent');
    Reflect.deleteProperty(navigator, 'standalone');
    window.localStorage.removeItem('ovh.keepAwake');
    window.history.replaceState(null, '', '/');
  }
});

const setupOptions = [
  {
    id: 'gpt-live',
    label: 'Voice One',
    keyUrl: 'https://example.com/one',
    costNote: 'Usage is billed.',
  },
  {
    id: 'gemini-live',
    label: 'Voice Two',
    keyUrl: 'https://example.com/two',
    costNote: 'Check your plan.',
    environmentVariable: 'VOICE_KEY',
  },
];

async function submitSetup(key?: string, cost?: string) {
  const form = document.querySelector<HTMLFormElement>('main form')!;
  if (key !== undefined) form.querySelector<HTMLInputElement>('[name=key]')!.value = key;
  if (cost !== undefined) form.querySelector<HTMLInputElement>('[name=cost]')!.value = cost;
  await push(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}

test('setup keeps the workspace idle until the home is ready and offers recovery if status fails', async () => {
  const app = fakes();
  let requests = 0;
  app.ports.api.setupStatus = () => {
    requests++;
    return requests === 1
      ? Promise.reject(new Error('network'))
      : Promise.resolve({ status: 'setup_required' });
  };
  await render(app);
  expect(page()).toContain('Check that the server is running');
  expect(app.log).not.toContain('subscribe');
  await click('Try again');
  expect(page()).toContain('Open the server’s local address');
  expect(get('API keys').getAttribute('href')).toBe('/settings/api-keys');
});

test('setup validates the chosen source and optional limit then starts the regular call', async () => {
  const app = fakes();
  const result = Promise.withResolvers<import('@ovh/core/contracts').SetupResult>();
  const signals: AbortSignal[] = [];
  app.ports.api.setupStatus = () =>
    Promise.resolve({ status: 'setup_required', providers: setupOptions });
  app.ports.api.saveSetup = (input) => {
    expect(input).toEqual({ provider: 'gemini-live', useEnvironment: true, maxCostUsd: 3.25 });
    return result.promise;
  };
  app.env.microphoneMeter = (signal) => {
    signals.push(signal);
    return signals.length === 1
      ? Promise.reject(new DOMException('Denied', 'NotAllowedError'))
      : Promise.resolve({ level: () => 0.4 });
  };
  await render(app);
  expect(document.querySelector<HTMLInputElement>('input[value=gpt-live]')!.checked).toBe(true);
  await click('Use dark theme');
  await push(() => document.querySelector<HTMLInputElement>('input[value=gemini-live]')!.click());
  await click('Continue');
  expect(page()).toContain('VOICE_KEY');
  await click('Back');
  expect(document.querySelector<HTMLInputElement>('input[value=gemini-live]')!.checked).toBe(true);
  await click('Continue');
  await push(() => document.querySelector<HTMLInputElement>('input[name=useEnvironment]')!.click());
  expect(document.querySelector('input[type=password]')).toBeDefined();
  expect(document.querySelector('input[type=password]')?.getAttribute('autocomplete')).toBe(
    'new-password',
  );
  await push(() => document.querySelector<HTMLInputElement>('input[name=useEnvironment]')!.click());
  const cost = document.querySelector<HTMLInputElement>('input[name=cost]')!;
  await push(() => cost.dispatchEvent(new Event('invalid', { cancelable: true })));
  expect(page()).toContain('Enter a number of 0 or more');
  await push(() => cost.dispatchEvent(new Event('input', { bubbles: true })));
  expect(page()).not.toContain('Enter a number of 0 or more');
  await submitSetup(undefined, '3.25');
  expect(get('Checking…').hasAttribute('disabled')).toBe(true);
  await push(() => result.resolve({ status: 'ready', store: 'env' }));
  expect(page()).toContain('Using the server environment');
  expect(app.env.readSetupProgress()).toBe('microphone');
  expect(page()).toContain('Step 3 of 4');
  await click('Test microphone');
  expect(page()).toContain('Allow it in your browser’s site settings');
  await click('Try microphone again');
  await push(app.env.tick);
  expect(document.querySelector('[role=meter]')!.getAttribute('aria-valuenow')).toBe('40');
  await click('Continue');
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(app.env.readSetupProgress()).toBe('call');
  expect(page()).toContain('Start your first conversation');
  const pending = Promise.withResolvers<void>();
  app.gate = pending.promise;
  await click('Start conversation');
  expect(page()).toContain('Connecting…');
  await click('Cancel');
  await click('Start conversation');
  await push(app.env.tick);
  expect(page()).toContain('The connection took too long');
  app.gate = Promise.resolve();
  await click('Start conversation');
  expect(get('End call')).toBeDefined();
  expect(page()).toContain('Ask a short question after the tone');
  expect(app.env.readSetupProgress()).toBe('call');
  await click('Mute microphone');
  await click('Unmute microphone');
  await push(() => app.playing(true));
  await click('Interrupt');
  await push(() => app.status('reconnecting', 'reconnecting'));
  expect(named('Cancel')).toBeUndefined();
  expect(get('End call')).toBeDefined();
  await click('End call');
  expect(page()).toContain('No voice answer yet.');
  expect(app.env.readSetupProgress()).toBe('call');
  await click('Skip voice test');
  expect(app.env.readSetupProgress()).toBeUndefined();
  expect(page()).not.toContain('Start your first conversation');
  await push(() => pending.resolve());
});

test('setup allows retrying a pasted key and shows the file warning and microphone help', async () => {
  const app = fakes();
  let saves = 0;
  app.ports.api.setupStatus = () =>
    Promise.resolve({ status: 'setup_required', providers: setupOptions });
  app.ports.api.saveSetup = (input) => {
    expect(input).toEqual({ provider: 'gpt-live', key: 'fixture-key' });
    saves++;
    if (saves === 1) return Promise.reject(new ApiError(403));
    if (saves === 2) return Promise.reject(new ApiError(422, undefined, 'invalid_key'));
    if (saves === 3) return Promise.reject(new Error('network'));
    return Promise.resolve({
      status: 'ready',
      store: 'file',
      warning: 'The key is stored in a private file.',
    });
  };
  let captures = 0;
  app.env.microphoneMeter = () => {
    captures++;
    if (captures === 1) return Promise.reject(new DOMException('Absent', 'NotFoundError'));
    if (captures === 2) return Promise.reject(new Error('Device unavailable'));
    return Promise.resolve({ level: () => 0.1 });
  };
  await render(app);
  await click('Continue');
  await submitSetup(' fixture-key ');
  expect(page()).toContain('Open the server’s local address');
  await submitSetup('fixture-key');
  expect(page()).toContain('The provider rejected the key');
  await submitSetup('fixture-key');
  expect(page()).toContain('Check that the server is running');
  await submitSetup('fixture-key');
  expect(page()).toContain('The key is stored in a private file.');
  await click('Test microphone');
  expect(page()).toContain('Connect a microphone');
  await click('Try microphone again');
  expect(page()).toContain('Check your device and browser permissions');
  await click('Try microphone again');
  await click('Continue');
  app.fail.add('start');
  await click('Start conversation');
  expect(page()).toContain('Audio could not start');
  await click('Skip voice test');
  expect(page()).toContain('What can I do for you?');
  expect(app.env.readSetupProgress()).toBeUndefined();
});

test('a resumed microphone step can be skipped after a capture failure', async () => {
  const app = fakes();
  app.env.writeSetupProgress('microphone');
  app.env.microphoneMeter = () => Promise.reject(new Error('Device unavailable'));
  await render(app);
  expect(page()).toContain('Voice connection settings are saved.');
  const status = document.querySelector('main [role=status]');
  await click('Test microphone');
  expect(document.querySelector('main [role=status]')).toBe(status);
  await click('Skip voice test');
  expect(page()).toContain('What can I do for you?');
  expect(app.env.readSetupProgress()).toBeUndefined();
});

test('a saved first-call step can restore sign-in or finish without starting a call', async () => {
  const app = fakes();
  app.env.writeSetupProgress('call');
  await render(app);
  expect(page()).toContain('Your provider may charge your account');
  await push(() => app.events().signIn?.());
  expect(get('Sign in').getAttribute('href')).toBe('/auth/login');
  expect(get('Start conversation').hasAttribute('disabled')).toBe(true);
  await click('Skip voice test');
  expect(app.env.readSetupProgress()).toBeUndefined();
  expect(app.log).not.toContain('create');
  await push(() => unmount());
  await render(app);
  expect(page()).toContain('What can I do for you?');
  expect(page()).not.toContain('Start your first conversation');
});

test('returning from API key settings resumes the saved first call', async () => {
  const app = fakes();
  app.env.writeSetupProgress('call');
  app.env.route.go('/settings/api-keys');
  await render(app);
  expect(named('Skip voice test')).toBeUndefined();
  await click('Back to app');
  expect(page()).toContain('Start your first conversation');
  expect(app.env.readSetupProgress()).toBe('call');
});

test.each([false, true])(
  'restored agent setup can finish with an added agent: %s',
  async (added) => {
    const app = fakes();
    app.env.writeSetupProgress('agents');
    if (added) app.capabilities.agents[0]!.configured = 'unlock';
    await render(app);
    expect(page()).toContain('Add your coding agents');
    expect(get(added ? 'Remove agent Claude Code' : 'Add agent Claude Code')).toBeDefined();
    expect(named('Add agent Codex')).toBeUndefined();
    expect(app.log).toContain('capabilities');
    expect(app.log).not.toContain('create');
    await click(added ? 'Done' : 'Skip');
    expect(app.env.readSetupProgress()).toBeUndefined();
    expect(page()).not.toContain('Add your coding agents');
    expect(get('Start conversation')).toBeDefined();
  },
);

for (const code of [401, 403, 404, 500]) {
  test(`saved microphone step waits for current setup status after HTTP ${code}`, async () => {
    const app = fakes();
    app.env.writeSetupProgress('microphone');
    app.auth = code === 401 || code === 404 ? 'signed-out' : 'signed-in';
    app.ports.api.setupStatus = () => Promise.reject(new ApiError(code));
    await render(app);
    expect(app.env.readSetupProgress()).toBe('microphone');
    expect(page()).not.toContain('API key verified');
    expect(named('Test microphone')).toBeUndefined();
    if (app.auth === 'signed-out') expect(get('Sign in').getAttribute('href')).toBe('/auth/login');
    app.ports.api.setupStatus = () => Promise.resolve({ status: 'ready' });
    await click('Try again');
    expect(get('Test microphone')).toBeDefined();
    expect(page()).not.toContain('API key verified');
  });
}

test('the app can still open on a legacy server without a setup route', async () => {
  const app = fakes();
  app.ports.api.setupStatus = () => Promise.reject(new ApiError(404));
  await render(app);
  expect(page()).toContain('What can I do for you?');
  expect(app.env.readSetupProgress()).toBeUndefined();
});

test('setup distinguishes settings save failures from a required restart', async () => {
  const app = fakes();
  app.ports.api.setupStatus = () =>
    Promise.resolve({ status: 'setup_required', providers: setupOptions });
  let code = 'profile_save_failed';
  app.ports.api.saveSetup = () => Promise.reject(new ApiError(500, undefined, code));
  await render(app);
  await click('Continue');
  await submitSetup('fixture-key');
  expect(page()).toContain('The voice settings could not be saved.');
  expect(app.env.readSetupProgress()).toBeUndefined();
  code = 'key_saved_profile_failed';
  await submitSetup('fixture-key');
  expect(page()).toContain('retry with the same key.');
  expect(app.env.readSetupProgress()).toBeUndefined();
  code = 'profile_saved_restart_required';
  await submitSetup('fixture-key');
  expect(page()).toContain('Restart the server, then reload this page to continue.');
  expect(app.env.readSetupProgress()).toBe('microphone');
  expect(page()).not.toContain('API key verified');
});

test('home keeps the central voice action and configuration is only in Settings', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  app.ports.api.liveSettings = () => Promise.reject(new Error('Catalog offline'));
  await render(app);
  expect(page()).not.toContain('Ready to start');
  for (const hidden of ['OpenAI GPT-Live', 'gpt-live-1.1', 'WebRTC', 'Effective configuration'])
    expect(page()).not.toContain(hidden);
  expect(get('Start conversation').closest('[role=group]')).toBeNull();
  expect(named('Interrupt')).toBeUndefined();
  expect(named('Mute microphone')).toBeUndefined();
  expect(page()).not.toContain('Signed in');
  expect(named('Signed in')).toBeUndefined();
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  await click('Diagnostics');
  const panel = activePanel();
  expect(panel.querySelector('input, select, textarea, button')).toBeNull();
  expect(panel.textContent).toContain('OpenAI GPT-Live');
  expect(panel.textContent).toContain('gpt-live-1.1');
  expect(panel.textContent).toContain('WebRTC');
  expect(panel.textContent).toContain('Source: Folder and profile settings');
  expect(panel.textContent).toContain('Source: unlock.toml');
  await click('Back to app');
  expect(document.activeElement).toBe(get('Settings'));
});

test.each([false, true])(
  'Advanced keeps one copyable full path during a call (phone=%p)',
  async (phone) => {
    const app = fakes(phone ? [narrowQuery] : []);
    await render(app);
    await click('Start conversation');
    if (phone) await click('Show conversations');
    await openMenu(get('Settings'));
    await click('Voice and preferences');
    expect(activePanel().querySelector('[aria-label="Working folder"]')).toBeNull();
    await click('Advanced');
    const folder = activePanel().querySelector('[aria-label="Working folder"]')!;
    expect(folder.querySelector('code')?.textContent).toBe('/work/inventory');
    expect(activePanel().textContent.split('/work/inventory')).toHaveLength(2);
    await click('Copy working folder path');
    expect(app.env.values.get('clipboard')).toBe('/work/inventory');
    expect(folder.textContent).toContain('Path copied.');
    app.env.copy = () => Promise.reject(new Error('Clipboard unavailable'));
    await click('Copy working folder path');
    expect(folder.querySelector('[role=alert]')?.textContent).toContain('Select the path');
    expect(folder.querySelector('code')?.textContent).toBe('/work/inventory');
    expect(named('End call')).toBeDefined();
    expect(app.log).not.toContain('stop');
  },
);

test('effective configuration supports retry and offers sign-in for an expired session', async () => {
  const app = fakes();
  app.fail.add('effective');
  await settings(app);
  await click('Diagnostics');
  expect(page()).toContain('Configuration could not be loaded');
  app.fail.delete('effective');
  await click('Try again');
  expect(activePanel().textContent).toContain('OpenAI GPT-Live');
  await click('Back to app');
  app.ports.api.effectiveConfig = () => Promise.reject(new ApiError(401));
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  await click('Diagnostics');
  expect(get('Sign in to view the configuration').getAttribute('href')).toBe(
    '/auth/login?returnTo=%2Fsettings%2Fdiagnostics',
  );
});

test('Advanced loads its own configuration, retries in place and hides sources if access is lost', async () => {
  const app = fakes();
  const effective = await app.ports.api.effectiveConfig();
  const profileFile = 'OVH home: state/workspaces/imported.toml';
  const configuration = {
    ...effective,
    capabilities: { profileFile, tools: [], agents: [], handWork: [] },
  };
  const first = Promise.withResolvers<typeof configuration>();
  let requests = 0;
  app.ports.api.effectiveConfig = async () => {
    requests++;
    if (requests === 1) return first.promise;
    if (requests === 2) return configuration;
    throw new ApiError(requests === 3 ? 403 : 401);
  };

  await settings(app);
  expect(requests).toBe(0);
  await click('Advanced');
  expect(requests).toBe(1);
  expect(activePanel().textContent).toContain('Loading settings');
  expect(activePanel().textContent).not.toContain(profileFile);
  await push(() => first.reject(new ApiError(500)));
  expect(activePanel().querySelector('[role=alert]')?.textContent).toContain(
    'Settings could not be loaded.',
  );
  await click('Try again');
  expect(requests).toBe(2);
  expect(activePanel().textContent).toContain(profileFile);

  await click('Edit call time limits in Models');
  expect(app.env.route.path()).toBe('/settings/models');
  expect(document.activeElement?.textContent).toBe('Call time limits');
  await click('Advanced');
  expect(activePanel().textContent).toContain('This browser may not view these settings.');
  expect(activePanel().textContent).not.toContain(profileFile);
  await click('Try again');
  expect(get('Sign in to view these settings').getAttribute('href')).toBe(
    '/auth/login?returnTo=%2Fsettings%2Fadvanced',
  );
  expect(activePanel().textContent).not.toContain(profileFile);
});

test('effective configuration keeps loading feedback in its own tab', async () => {
  const app = fakes();
  app.ports.api.effectiveConfig = () => new Promise(() => {});
  await settings(app);
  await click('Diagnostics');
  expect(activePanel().textContent).toContain('Loading configuration');
});

test('a provider failure before the first audio keeps Home available for retry', async () => {
  const app = fakes();
  app.fail.add('provider');
  await render(app);
  await click('Start conversation');
  expect(page()).toContain('The voice provider refused the connection');
  expect(page()).toContain('Settings > API keys');
  expect(page()).not.toContain('Ready to start');
  expect(named('Interrupt')).toBeUndefined();
  expect(named('Mute microphone')).toBeUndefined();
  app.fail.delete('provider');
  await click('Start conversation');
  expect(named('Mute microphone')).toBeDefined();
  await click('End call');
  await click('New conversation');
  expect(get('Start conversation').closest('[role=group]')).toBeNull();
  expect(page()).not.toContain('Ready to start');
});

test('a running call and the address survive the settings page', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  expect(app.ports.env.route.path()).toBe('/settings');
  expect(page()).toContain('Call in progress');
  await click('API keys');
  expect(app.ports.env.route.path()).toBe('/settings/api-keys');
  expect(app.log).not.toContain('finish');
  await click('Go to call');
  expect(app.ports.env.route.path()).toBe('/c/conv_00000000000000000000000001');
  expect(get('End call')).toBeDefined();
});

test('API keys replaces a stored key and explains the ones it cannot change', async () => {
  const app = fakes();
  await settings(app);
  await click('API keys');
  expect(activePanel().textContent).toContain('saved-key');
  expect(activePanel().textContent).toContain('Key missing');
  expect(activePanel().textContent).toContain('Set or change this variable on the server');
  await click('Enter key');
  expect(activePanel().querySelectorAll('form')).toHaveLength(1);
  const submit = async () => {
    const form = activePanel().querySelector('form')!;
    form.querySelector('input')!.value = 'secret';
    await push(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  };
  await submit();
  expect(app.log).toContain('secret key 6');
  expect(activePanel().textContent).toContain('Key saved.');
  await click('Enter key');
  expect(activePanel().querySelector('input')!.value).toBe('');
  app.ports.api.saveSecret = () => Promise.reject(new ApiError(429));
  await submit();
  expect(activePanel().textContent).toContain('Too many attempts.');
  app.ports.api.saveSecret = () => Promise.reject(new ApiError(500, 'internal'));
  await submit();
  expect(activePanel().textContent).toContain(
    'The key could not be saved. Check access to its source.',
  );
});

test('a phone shows the list first, then one page with Back', async () => {
  const app = fakes([narrowQuery]);
  app.ports.api.instructions = () =>
    Promise.resolve({
      active: null,
      next: {
        loadedAt: '2026-12-12T13:00:00.000Z',
        levels: [
          {
            kind: 'global-rule',
            folder: '~/.ovh',
            file: { path: '~/.ovh/AGENTS.md', loaded: true },
            shadowed: [],
          },
          {
            kind: 'project-rule',
            folder: './',
            file: { path: './CLAUDE.md', loaded: false },
            shadowed: [],
          },
        ],
      },
      projectTrusted: true,
      skills: [{ path: './.ovh/skills/example/SKILL.md', kind: 'skill', loaded: true }],
    });
  await render(app);
  await click('Show conversations');
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  expect(named('Copy working folder path')).toBeUndefined();
  expect(activePanel().querySelector('[aria-label="Applies to"]')).toBeNull();
  expect(activePanel().textContent).not.toContain('Profile:');
  await click('MCP servers');
  expect(activePanel().textContent).toContain('~/.ovh/mcp.toml');
  expect(activePanel().textContent).toContain('~/.ovh/profiles/work/profile.toml');
  await click('Back');
  expect(app.ports.env.route.path()).toBe('/settings');
  for (const [name, text] of [
    ['Personalization', '~/.ovh/AGENTS.md'],
    ['Account & session', 'No sign-in'],
    ['Advanced', 'OVH home: hooks.toml'],
    ['Device', 'System default'],
  ] as const) {
    await click(name);
    expect(activePanel().textContent).toContain(text);
    await click('Back');
  }
  await click('Back');
  expect(app.ports.env.route.path()).toBe('/');
});

test('Advanced identifies the settings file used for the imported working folder', async () => {
  const app = fakes();
  const effective = await app.ports.api.effectiveConfig();
  const profileFile = 'OVH home: state/workspaces/imported.toml';
  app.ports.api.effectiveConfig = () =>
    Promise.resolve({
      ...effective,
      capabilities: { profileFile, tools: [], agents: [], handWork: [] },
    });
  await settings(app);
  await click('Advanced');
  const files = Array.from(activePanel().querySelectorAll('code'), (node) => node.textContent);
  expect(files.filter((file) => file === profileFile)).toHaveLength(2);
  expect(files).not.toContain('~/.ovh/profiles/work/profile.toml');
});

test('Personalization explains when there are no rule files', async () => {
  await settings(fakes());
  await click('Personalization');
  expect(activePanel().textContent).toContain('No rule file found');
  expect(activePanel().textContent).toContain('Checked at');
});

test('Personalization can retry a reload and keeps the active call rules visible', async () => {
  const app = fakes();
  const next: InstructionSettings['next'] = {
    loadedAt: '2026-12-12T13:00:00.000Z',
    levels: [
      {
        kind: 'project-rule',
        folder: './',
        file: { path: './CLAUDE.md', loaded: true },
        shadowed: [],
      },
    ],
  };
  app.ports.api.instructions = () =>
    Promise.resolve({ active: next, next, projectTrusted: true, skills: [] });
  const reload = Promise.withResolvers<InstructionSettings>();
  const request = spyOn(app.ports.api, 'reloadInstructions')
    .mockRejectedValueOnce(new ApiError(503))
    .mockImplementation(() => reload.promise);
  await settings(app);
  await click('Personalization');
  await click('Reload rules');
  expect(activePanel().querySelector('[role="alert"]')?.textContent).toContain(
    'Rules could not be reloaded',
  );
  await click('Reload rules');
  expect(activePanel().textContent).toContain('Reloading rules');
  await click('Reload rules');
  expect(request).toHaveBeenCalledTimes(2);
  await push(() =>
    reload.resolve({
      active: next,
      next: {
        loadedAt: '2026-12-12T13:01:00.000Z',
        levels: [
          {
            ...next.levels[0]!,
            file: { path: './AGENTS.md', loaded: true },
            shadowed: ['./CLAUDE.md'],
          },
        ],
      },
      projectTrusted: true,
      skills: [],
    }),
  );
  const [following, active] = activePanel().querySelectorAll('section');
  expect(following?.textContent).toContain('./AGENTS.md');
  expect(following?.textContent).toContain('selected file takes priority');
  expect(active?.textContent).toContain('./CLAUDE.md');
  expect(active?.textContent).not.toContain('./AGENTS.md');
  expect(activePanel().textContent).toContain('Rules reloaded');
});

test('Personalization keeps the current skill catalog visible through a reload and reports its sources', async () => {
  const app = fakes();
  const base = await app.ports.api.skillSettings();
  const next: SkillSettings['next'] = {
    loadedAt: '2026-12-15T12:00:00.000Z',
    roots: [
      { path: '/shared', kind: 'standard', scope: 'global', status: 'ready', diagnostics: [] },
      { path: '/project', kind: 'standard', scope: 'project', status: 'missing', diagnostics: [] },
      {
        path: '/pi',
        kind: 'native',
        native: 'pi',
        scope: 'global',
        status: 'ready',
        diagnostics: [],
      },
      { path: '/missing', kind: 'explicit', scope: 'profile', status: 'missing', diagnostics: [] },
      {
        path: '/manual',
        kind: 'explicit',
        scope: 'profile',
        status: 'error',
        diagnostics: ['/manual: Directory read failed', '/manual/folder: Folder read failed'],
      },
    ],
    entries: [
      {
        name: 'review',
        description: 'From Pi',
        installedPath: '/pi/review/SKILL.md',
        resolvedPath: '/pi/review/SKILL.md',
        linked: false,
        root: 2,
        status: 'shadowed',
      },
      {
        name: 'review',
        description: 'From shared',
        installedPath: '/shared/review/SKILL.md',
        resolvedPath: '/target/review/SKILL.md',
        linked: true,
        root: 0,
        status: 'selected',
      },
      {
        name: 'filtered',
        description: 'Filtered description',
        installedPath: '/manual/filtered/SKILL.md',
        resolvedPath: '/manual/filtered/SKILL.md',
        linked: false,
        root: 4,
        status: 'filtered',
      },
    ],
  };
  const shared: SkillSourceSelection = {
    skill_sources: { value: [], origin: 'global-settings' },
    skill_paths: { value: ['/manual'], origin: 'profile:global:work' },
  };
  const folder: SkillSourceSelection = {
    skill_sources: { value: ['pi'], origin: 'imported-profile' },
    skill_paths: { value: ['/missing', '/manual'], origin: 'folder-settings' },
  };
  app.ports.api.skillSettings = () =>
    Promise.resolve({
      ...base,
      next,
      active: next,
      selection: folder,
      global: shared,
      folder,
    });
  const reply = Promise.withResolvers<SkillSettings>();
  const load = spyOn(app.ports.api, 'reloadSkills')
    .mockRejectedValueOnce(new Error('Offline'))
    .mockImplementation(() => reply.promise);
  await settings(app);
  await click('Personalization');
  for (const label of [
    'Skills for the active call',
    'the imported configuration',
    'working folder settings',
    'Lower priority',
    'Excluded by skill filter',
    '/target/review/SKILL.md',
    'Directory read failed',
    '/manual/folder: Folder read failed',
    'Directory not found',
    'A different setting takes priority here',
  ])
    expect(activePanel().textContent).toContain(label);
  await click('Reload skills');
  expect(activePanel().querySelector('[role="alert"]')?.textContent).toContain('Try again.');
  expect(activePanel().textContent).toContain('From shared');
  await click('Reload skills');
  await click('Reload skills');
  expect(load).toHaveBeenCalledTimes(2);
  expect(activePanel().textContent).toContain('Reloading skills');
  await push(() => reply.resolve({ ...base, selection: shared, global: shared }));
  expect(activePanel().textContent).toContain('Skills reloaded');
  expect(activePanel().textContent).toContain('No skills found');
  expect(activePanel().textContent).toContain('shared profile');
});

test('Personalization edits a trusted scope, retries an invalid directory and resets its preferences', async () => {
  const app = fakes();
  const base = await app.ports.api.skillSettings();
  const shared: SkillSourceSelection = {
    skill_sources: { value: [], origin: 'global' },
    skill_paths: { value: [], origin: 'global' },
  };
  const project: SkillSourceSelection = {
    skill_sources: { value: ['codex'], origin: 'project-settings' },
    skill_paths: { value: ['/configured'], origin: 'profile:project:work' },
  };
  const configured: SkillSettings = {
    ...base,
    global: shared,
    project,
    projectTrusted: true,
    selection: project,
  };
  app.ports.api.skillSettings = () => Promise.resolve(configured);
  const pending = Promise.withResolvers<SkillSettings>();
  const save = spyOn(app.ports.api, 'saveSkillSettings')
    .mockRejectedValueOnce(new ApiError(400, 'Enter an absolute directory path'))
    .mockImplementationOnce(() => pending.promise)
    .mockResolvedValue(configured);
  await settings(app);
  await click('Personalization');
  const scope = activePanel().querySelector('select')!;
  await push(() => {
    scope.value = 'project';
    scope.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(activePanel().textContent).toContain('trusted folder profile');
  const native = (name: string) =>
    [...activePanel().querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find(
      (input) => input.closest('label')?.textContent === name,
    )!;
  await push(() => native('Codex').click());
  await push(() => native('Pi').click());
  await click('Remove /configured');
  const input = activePanel().querySelector<HTMLInputElement>(
    '[aria-describedby="skill-directory-format"]',
  )!;
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      '/added',
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  });
  await click('Save skill sources');
  expect(activePanel().querySelector('[role="alert"]')?.textContent).toContain(
    'Enter an absolute directory path',
  );
  await click('Save skill sources');
  expect(activePanel().textContent).toContain('Saving skill sources');
  await click('Save skill sources');
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith({
    scope: 'project',
    skill_sources: ['pi'],
    skill_paths: ['/added'],
  });
  await push(() =>
    pending.resolve({
      ...configured,
      project: {
        skill_sources: { value: ['pi'], origin: 'project-settings' },
        skill_paths: { value: ['/added'], origin: 'project-settings' },
      },
    }),
  );
  expect(activePanel().textContent).toContain('Skill sources saved');
  await click('Use inherited sources');
  expect(save).toHaveBeenLastCalledWith({
    scope: 'project',
    skill_sources: null,
    skill_paths: null,
  });
  await push(() => native('Codex').click());
  await push(() => native('Codex').click());
  await click('Remove /configured');
  await click('Save skill sources');
  expect(save).toHaveBeenLastCalledWith({ scope: 'project', skill_paths: [] });
});

test('MCP settings show profile membership, authorize and remove a shared grant', async () => {
  const app = fakes([narrowQuery]);
  const sourcePath = '~/.ovh/mcp.toml';
  const server: McpServerStatus = {
    name: 'linear',
    sourcePath,
    transport: 'http',
    status: 'needs auth',
    selected: true,
    oauth: true,
    signedIn: false,
  };
  app.ports.api.mcpSettings = () =>
    Promise.resolve({
      configFiles: [sourcePath],
      profileFile: '~/.ovh/profiles/work/profile.toml',
      configError: true,
      servers: [
        { ...server },
        {
          ...server,
          name: 'chief',
          selected: false,
          status: 'ok',
          transport: 'stdio',
          oauth: false,
        },
        { ...server, name: 'circleback', status: 'ok', signedIn: true },
      ],
    });
  app.ports.api.mcpSignIn = () => Promise.reject(new ApiError(502));
  app.ports.api.mcpSignOut = () => Promise.reject(new ApiError(500));
  app.ports.env.route.navigate = (url) => void app.log.push(url);
  app.ports.env.route.go('/settings/mcp?signin=failed');
  await render(app);
  expect(page()).toContain('Excluded from calls');
  expect(page()).toContain('Some server settings could not be loaded');
  expect(page()).toContain('Sign-in did not complete');
  expect(page()).not.toContain('Access token expires');
  await click('Sign in to linear');
  expect(page()).toContain('Could not start sign-in');
  await click('Sign out of circleback');
  expect(page()).toContain('Could not sign out');

  const url = 'https://example.test/authorize';
  app.ports.api.mcpSignIn = () => Promise.resolve({ authorizationUrl: url });
  await click('Sign in to linear');
  expect(app.log).toContain(url);
  Object.assign(server, { status: 'ok', signedIn: true, expiresAt: 1800000000000 });
  await click('Refresh status');
  expect(page()).toContain('Access token expires');
  expect(named('Sign in to linear')).toBeUndefined();
  app.ports.api.mcpSignOut = (name) => {
    expect(name).toBe('linear');
    Object.assign(server, { status: 'needs auth', signedIn: false });
    return Promise.resolve();
  };
  await click('Sign out of linear');
  expect(page()).toContain('Signed out.');
  expect(named('Sign in to linear')).toBeDefined();
});

test('MCP settings preview a specific selection and offer only the missing legacy permissions', async () => {
  const app = fakes([narrowQuery]);
  const api = app.ports.api;
  const server: McpServerStatus = {
    name: 'notes',
    sourcePath: 'settings.toml',
    activeTarget: 'https://example.test/mcp',
    transport: 'http',
    status: 'ok',
    enabled: true,
    selected: false,
    oauth: false,
    signedIn: false,
    selectionRevision: 'b'.repeat(64),
  };
  const select = spyOn(api, 'mcpSetSelected').mockImplementation((input) => {
    server.selected = input.selected;
    return Promise.resolve({ saved: true, restartRequired: false });
  });
  const grant = spyOn(api, 'changeCapabilities');
  let locked = false;
  api.mcpSettings = () =>
    Promise.resolve({
      configFiles: [],
      profileFile: 'profile.toml',
      configError: false,
      canManage: true,
      servers: [server],
      permissions: {
        discover: 'allowed',
        call: 'allowed',
        status: 'missing',
        scope: 'profile',
        locked,
      },
    });
  app.ports.env.route.go('/settings/mcp');
  await render(app);
  expect(named('Reload Tools for notes')).toBeUndefined();
  await click('Select notes for calls');
  expect(document.activeElement?.textContent).toContain('https://example.test/mcp');
  expect(select).not.toHaveBeenCalled();
  await click('Select server');
  expect(select).toHaveBeenCalledWith({
    server: 'notes',
    revision: 'b'.repeat(64),
    selected: true,
  });
  expect(named('Reload Tools for notes')).toBeDefined();
  await click('Review tool permissions');
  expect(page()).toContain('other working folders using this profile');
  expect(page()).toContain(
    'Allow reading tool task status, outcomes and further pages of long results.',
  );
  expect(grant).not.toHaveBeenCalled();
  await click('Save permissions');
  expect(grant).toHaveBeenCalledWith({ tools: { status: true } });
  expect(document.activeElement?.textContent).toBe('Tool permissions');
  locked = true;
  await click('Refresh status');
  expect(named('Review tool permissions')).toBeUndefined();
  expect(page()).toContain('Add status to the effective profile.tools.enabled list.');
});

test('MCP settings can save only discovery, apply it after a call and remove the server', async () => {
  const app = fakes([narrowQuery]);
  const api = app.ports.api;
  const server: McpServerStatus = {
    name: 'notes',
    sourcePath: 'profile.toml',
    transport: 'http',
    status: 'ok',
    enabled: true,
    selected: true,
    oauth: false,
    signedIn: false,
    selectionRevision: 'b'.repeat(64),
  };
  const permissions: McpToolPermissions = {
    discover: 'missing',
    call: 'missing',
    status: 'missing',
    scope: 'working-folder',
    locked: false,
    busy: 'A voice call is running.',
  };
  api.mcpSettings = () =>
    Promise.resolve({
      configFiles: [],
      profileFile: 'profile.toml',
      configError: false,
      canManage: true,
      servers: [server],
      permissions,
    });
  const grant = spyOn(api, 'changeCapabilities')
    .mockRejectedValueOnce(new ApiError(409, 'Another setting controls these permissions.'))
    .mockImplementation((change) => {
      if (change.tools?.mcp_call)
        Object.assign(permissions, { call: 'allowed', status: 'allowed' });
      else Object.assign(permissions, { discover: 'pending', status: 'pending' });
      return api.capabilities();
    });
  const apply = spyOn(api, 'applyCapabilities').mockImplementation(() => {
    Object.assign(permissions, { discover: 'allowed', status: 'allowed' });
    return api.capabilities();
  });
  const select = spyOn(api, 'mcpSetSelected')
    .mockRejectedValueOnce(new ApiError(409, 'The saved connection changed.'))
    .mockImplementation((input) => {
      server.selected = input.selected;
      return Promise.resolve({ saved: true, restartRequired: false });
    });

  app.ports.env.route.go('/settings/mcp');
  await render(app);
  expect(named('Reload Tools for notes')).toBeUndefined();
  await click('Review tool permissions');
  expect(page()).toContain('Save now, then apply when the current work finishes.');
  expect(page()).not.toContain('other working folders using this profile');
  const box = document.querySelector<HTMLInputElement>(
    '#mcp-tool-permissions input[type=checkbox]',
  )!;
  await push(() => box.click());
  expect(box.checked).toBe(false);
  await click('Save permissions');
  expect(page()).toContain('Another setting controls these permissions.');
  await click('Save permissions');
  expect(grant).toHaveBeenLastCalledWith({ tools: { mcp_discover: true } });
  expect(get('Apply saved permissions')).toHaveProperty('disabled', true);
  delete permissions.busy;
  await click('Refresh status');
  await click('Apply saved permissions');
  expect(apply).toHaveBeenCalledTimes(1);
  expect(named('Reload Tools for notes')).toBeDefined();
  await click('Review tool permissions');
  expect(page()).toContain('Allow calling discovered tools.');
  await click('Save permissions');
  expect(grant).toHaveBeenLastCalledWith({ tools: { mcp_call: true } });

  await click('Remove notes from calls');
  expect(page()).toContain('Tool calls already sent can finish.');
  await click('Remove server');
  expect(page()).toContain('The saved connection changed.');
  await click('Cancel');
  await click('Remove notes from calls');
  await click('Remove server');
  expect(select).toHaveBeenLastCalledWith({
    server: 'notes',
    revision: 'b'.repeat(64),
    selected: false,
  });
  expect(named('Reload Tools for notes')).toBeUndefined();
});

test('MCP reload shows a server’s complete catalog, retries and keeps the previous result on failure', async () => {
  const app = fakes([narrowQuery]);
  const server: McpServerStatus = {
    name: 'fixture',
    sourcePath: '~/.ovh/mcp.toml',
    transport: 'http',
    status: 'ok',
    selected: true,
    oauth: false,
    signedIn: false,
  };
  const other = { ...server, name: 'other', selected: false };
  app.ports.api.mcpSettings = () =>
    Promise.resolve({
      configFiles: [server.sourcePath],
      profileFile: '~/.ovh/profile.toml',
      configError: false,
      servers: [server, other],
    });
  const pending = Promise.withResolvers<McpToolReload>();
  const reload = 'Reload Tools for fixture';
  let requests = 0;
  app.ports.api.mcpReloadTools = (name) => {
    expect(name).toBe('fixture');
    requests++;
    return pending.promise;
  };
  app.ports.env.route.go('/settings/mcp');
  await render(app);
  expect(named('Reload Tools for other')).toBeUndefined();
  await click(reload);
  await click(reload);
  expect(requests).toBe(1);
  expect(page()).toContain('Reloading tools');
  expect(get(reload).getAttribute('aria-disabled')).toBe('true');
  await push(() => pending.resolve({ status: 'announcement-required', command: 'fixture-mcp' }));
  expect(page()).toContain('Reloading starts fixture-mcp');
  expect(get(reload).getAttribute('aria-disabled')).toBe('false');

  const ready: Extract<McpToolReload, { status: 'ready' }> = {
    status: 'ready',
    directUpdate: 'sent',
    added: ['files', 'notes'],
    removed: ['old'],
    updated: ['search'],
    tools: [
      { name: 'files', qualifiedName: 'fixture__files', direct: 'sent', generic: 'current-call' },
      {
        name: 'notes',
        qualifiedName: 'fixture__notes',
        direct: 'unavailable',
        generic: 'unavailable',
      },
    ],
  };
  app.ports.api.mcpReloadTools = () => {
    server.tools = ready.tools;
    return Promise.resolve(ready);
  };
  await click(reload);
  expect(page()).toContain('Added files, notes');
  expect(page()).toContain('Removed old');
  expect(page()).toContain('Updated search');
  expect(page()).toContain('The provider has not confirmed the update');
  expect(page()).toContain('Direct update sent to this call · Via mcp_call in this call');
  expect(page()).toContain('Unavailable to voice');
  expect(get('2 tools discovered')).toBeDefined();

  app.ports.api.mcpReloadTools = () => Promise.resolve({ status: 'failed' });
  await click(reload);
  expect(page()).toContain('Showing tools from the last successful reload');
  expect(get('2 tools discovered')).toBeDefined();
  app.ports.api.mcpReloadTools = () => Promise.reject(new ApiError(404));
  await click(reload);
  expect(page()).toContain('This connection is unavailable to this call.');
  app.ports.api.mcpReloadTools = () => Promise.reject(new Error('Offline'));
  await click(reload);
  expect(page()).toContain('Could not reload tools. Try again.');

  const unchanged = {
    ...ready,
    directUpdate: 'unchanged' as const,
    added: [],
    removed: [],
    updated: [],
  };
  app.ports.api.mcpReloadTools = () => {
    server.tools = [{ ...ready.tools[0]!, direct: 'next-call', generic: 'next-call' }];
    return Promise.resolve({ ...unchanged, tools: server.tools });
  };
  await click(reload);
  expect(page()).toContain('No changes to the tool list.');
  expect(page()).toContain('Some tools are available starting with the next call.');
  expect(get('1 tool discovered')).toBeDefined();
  app.ports.api.mcpReloadTools = () => {
    server.tools = [];
    return Promise.resolve({ ...unchanged, tools: [] });
  };
  await click(reload);
  expect(page()).toContain('This server lists no enabled tools.');
});

function connectionInput(name: string) {
  return document.querySelector<HTMLInputElement>(`form input[name="${name}"]`)!;
}

/** Types into a field as a browser does, with the event the form listens to. */
function fillConnection(name: string, value: string) {
  const field = connectionInput(name);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

function connectionAuth(value: string) {
  const select = document.querySelector<HTMLSelectElement>('select[name="authentication"]')!;
  return push(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

test('MCP connection forms preserve input and focus, and verify the displayed revision', async () => {
  const app = fakes([narrowQuery]);
  const api = app.ports.api;
  let servers: McpServerStatus[] = [];
  api.mcpSettings = () =>
    Promise.resolve({
      servers,
      canManage: true,
      configError: false,
      configFiles: [],
      profileFile: 'profile.toml',
    });
  const target = 'https://example.test/mcp';
  const next = 'https://another.example.test/mcp';
  const saved = spyOn(api, 'mcpSaveConnection');
  saved.mockRejectedValueOnce(new ApiError(400, 'Enter a valid server address.'));
  saved.mockImplementation((input) => {
    const existing = servers[0];
    servers = [
      {
        name: input.server,
        source: 'settings',
        transport: 'http',
        status: 'ok',
        checked: false,
        enabled: true,
        selected: true,
        oauth: false,
        signedIn: false,
        sourcePath: 'settings.toml',
        activeTarget: existing?.activeTarget ?? input.url,
        savedTarget: input.url,
        savedRevision: 'b'.repeat(64),
        restartRequired: Boolean(existing),
        editable: input,
      },
    ];
    return Promise.resolve({ saved: true, restartRequired: Boolean(existing) });
  });
  app.ports.env.route.go('/settings/mcp');
  await render(app);
  await click('Add connection');
  expect(document.activeElement).toBe(connectionInput('server'));
  await push(() => fillConnection('server', 'fixture'));
  await push(() => fillConnection('url', target));
  await connectionAuth('bearer');
  await push(() => fillConnection('environment', 'MCP_TOKEN'));
  await click('Save connection');
  expect(page()).toContain('Enter a valid server address.');
  expect(connectionInput('environment').value).toBe('MCP_TOKEN');
  await click('Save connection');
  expect(saved).toHaveBeenLastCalledWith({
    server: 'fixture',
    url: target,
    bearerEnvironment: 'MCP_TOKEN',
  });
  expect(document.activeElement).toBe(get('Add connection'));
  await click('Edit fixture');
  expect(document.activeElement).toBe(connectionInput('url'));
  await click('Cancel');
  expect(document.activeElement).toBe(get('Edit fixture'));
  await click('Edit fixture');
  await push(() => fillConnection('url', next));
  await connectionAuth('oauth');
  await click('Save connection');
  expect(saved).toHaveBeenLastCalledWith({ server: 'fixture', url: next, oauth: true });
  expect(page()).toContain(`Loaded target ${target}`);
  expect(page()).toContain(`Saved target ${next}`);
  expect(page()).toContain('Reload Tools uses the loaded target.');

  const check = spyOn(api, 'mcpCheckSaved');
  check.mockRejectedValueOnce(new ApiError(409, 'The saved connection changed.'));
  check.mockResolvedValueOnce({ status: 'needs auth', target: next });
  await click('Check saved address for fixture');
  expect(page()).toContain('The saved connection changed.');
  await click('Check saved address for fixture');
  expect(check).toHaveBeenLastCalledWith({ server: 'fixture', revision: 'b'.repeat(64) });
  expect(page()).toContain('Sign-in required');

  const change = Promise.withResolvers<Awaited<ReturnType<typeof api.mcpSetEnabled>>>();
  api.mcpSetEnabled = (input) => {
    expect(input.server).toBe('fixture');
    servers = servers.map((row) => ({ ...row, enabled: input.enabled }));
    return input.enabled ? Promise.resolve({ saved: true, restartRequired: true }) : change.promise;
  };
  await click('Disable fixture');
  expect(page()).toContain('Working…');
  await push(() =>
    change.resolve({
      saved: true,
      restartRequired: true,
      tools: {
        status: 'ready',
        directUpdate: 'next-call',
        added: [],
        updated: [],
        removed: ['echo'],
        tools: [],
      },
    }),
  );
  expect(page()).toContain('Calls already sent can finish.');
  expect(page()).toContain('This call may still show the old tool names.');
  expect(named('Reload Tools for fixture')).toBeUndefined();
  await click('Enable fixture');
  expect(named('Reload Tools for fixture')).toBeDefined();
});

test('a separate voice key names its text and reasoning uses before entry', async () => {
  const app = fakes();
  const load = app.ports.api.secrets.bind(app.ports.api);
  app.ports.api.secrets = async () => {
    const list = await load();
    const voice = list.providers!.find(({ reference }) => reference === 'env')!;
    voice.use = 'Voice (selected), integrated reasoning, text chat with or without attachments';
    voice.separateKey = true;
    return list;
  };
  await settings(app);
  await click('API keys');
  await click('Save a key on this server');
  const scope = activePanel().querySelector('form')!;
  expect(scope.textContent).toContain(
    'voice (selected), integrated reasoning, text chat with or without attachments',
  );
  expect(scope.querySelector('input')!.value).toBe('');
});

test('API keys explains shared changes before saving and isolates an unreadable source', async () => {
  const app = fakes();
  const load = app.ports.api.secrets.bind(app.ports.api);
  app.ports.api.secrets = async () => {
    const list = await load();
    const [gemini, gpt] = list.providers!;
    gemini!.shared = [gpt!.reference];
    gemini!.separateKey = true;
    gemini!.keyUrl = 'https://example.test/keys';
    Object.assign(gpt!, {
      shared: [gemini!.reference],
      source: gemini!.source,
      name: gemini!.name,
      status: 'missing',
      writable: true,
    });
    list.providers!.push({
      ...gpt!,
      reference: 'search',
      provider: 'Test search service',
      use: 'Web search',
      source: 'op',
      name: 'search-key',
      shared: [],
      status: 'unreadable',
      writable: false,
      catalogCheck: false,
    });
    return list;
  };
  await settings(app);
  await click('API keys');
  expect(page()).toContain('Source unreadable');
  expect(page()).toContain('restore access to 1Password');
  expect(named('Check model list access')).toBeUndefined();
  const gemini = activePanel().querySelector('[aria-label="Key source saved-key"]')!;
  await push(() => gemini.querySelector('button')!.click());
  expect(page()).toContain('Saving here also replaces the key for OpenAI GPT-Live (Voice).');
  expect(get('Save shared key')).toBeDefined();
  expect(get('Get an API key').getAttribute('href')).toBe('https://example.test/keys');
  await click('Use a separate key');
  expect(page()).toContain('OpenAI GPT-Live (Voice) will keep using the current source.');
  expect(get('Save separate key')).toBeDefined();
  await click('Use a separate key');
  expect(activePanel().querySelector('form')).toBeNull();
});

test('API keys checks the model list only on request, with retry after a network failure', async () => {
  const app = fakes();
  const load = app.ports.api.secrets.bind(app.ports.api);
  const check = Promise.withResolvers<import('@ovh/core/contracts').ProviderCredentialCheck>();
  app.ports.api.secrets = async () => {
    const list = await load();
    const [gemini] = list.providers!;
    gemini!.status = 'unverified';
    gemini!.catalogCheck = false;
    gemini!.writable = false;
    list.providers!.push({
      reference: 'text',
      provider: 'Test text model',
      use: 'Text chat',
      slot: 'API key',
      status: 'no_reference',
      shared: [],
      catalogCheck: false,
      writable: false,
      separateKey: false,
      writeTarget: 'text-fixture',
    });
    return list;
  };
  const request = spyOn(app.ports.api, 'checkSecret').mockImplementation(() => check.promise);
  await settings(app);
  await click('API keys');
  expect(request).toHaveBeenCalledTimes(0);
  expect(page()).toContain('could incur usage charges');
  expect(page()).toContain('No key reference');
  expect(page()).toContain('Add a credential reference');
  expect(page()).toContain('open Settings at the server’s local address');
  await click('Check model list access');
  expect(get('Check model list access').getAttribute('aria-disabled')).toBe('true');
  await click('Check model list access');
  expect(request.mock.calls).toEqual([['env', 'fixture-env']]);
  await push(() => check.resolve({ status: 'inconclusive' }));
  expect(page()).toContain('The model list check did not finish.');
  expect(page()).toContain('Key available');
  expect(page()).toContain('Model list not checked.');
  request.mockResolvedValue({ status: 'verified' });
  await click('Check model list access');
  expect(page()).toContain('The provider returned its model list.');
  expect(request).toHaveBeenCalledTimes(2);
});

test('API keys groups a shared source while keeping permissions and checks per use', async () => {
  const app = fakes();
  const initial = await app.ports.api.secrets();
  const first = initial.providers![0]!;
  const second = {
    ...first,
    reference: 'text',
    provider: 'Test text provider',
    use: 'Typed replies',
    shared: [first.reference],
    writable: true,
    separateKey: true,
    catalogCheck: false,
    writeTarget: 'text-target',
    status: 'unverified' as const,
  };
  Object.assign(first, {
    status: 'unverified',
    shared: [second.reference],
    writable: false,
    separateKey: true,
  });
  app.ports.api.secrets = () =>
    Promise.resolve({
      keys: [],
      providers: [
        first,
        second,
        {
          ...second,
          reference: 'distinct',
          name: 'another-key',
          shared: [],
          writeTarget: 'distinct-target',
        },
      ],
    });
  const check = spyOn(app.ports.api, 'checkSecret').mockResolvedValue({ status: 'verified' });
  const save = spyOn(app.ports.api, 'saveSecret').mockResolvedValue();
  await settings(app);
  await click('API keys');
  const sources = activePanel().querySelectorAll('section[aria-label^="Key source "]');
  expect(sources).toHaveLength(2);
  const shared = sources[0]!;
  expect(shared.textContent.split('saved-key')).toHaveLength(2);
  const uses = shared.querySelectorAll('li');
  expect(uses).toHaveLength(2);
  expect(uses[0]!.textContent).toContain('Model list not checked.');
  expect(uses[1]!.textContent).not.toContain('Model list not checked.');
  expect(shared.textContent.match(/Change key/g)).toHaveLength(1);
  expect(shared.textContent.match(/Use a separate key/g)).toHaveLength(2);
  expect(check).not.toHaveBeenCalled();
  await click('Check model list access');
  expect(check.mock.calls).toEqual([[first.reference, first.writeTarget]]);
  const sourceEdit = [...uses[1]!.querySelectorAll('button')].find(
    (button) => button.textContent === 'Change key',
  )!;
  await push(() => sourceEdit.click());
  const form = shared.querySelector('form')!;
  expect(form.textContent).toContain('Google Gemini Live (Voice)');
  form.querySelector('input')!.value = 'synthetic-replacement';
  await push(() => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  expect(save.mock.calls).toEqual([['text', 'synthetic-replacement', 'text-target', false]]);
  save.mockImplementation((_reference, _value, _target, separate) => {
    if (separate) {
      Object.assign(first, {
        name: 'private-voice-key',
        shared: [],
        writable: true,
        separateKey: false,
      });
      second.shared = [];
    }
    return Promise.resolve();
  });
  await click('Use a separate key');
  const separate = shared.querySelector('form')!;
  separate.querySelector('input')!.value = 'synthetic-private';
  await push(() =>
    separate.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(save.mock.calls.at(-1)).toEqual([
    first.reference,
    'synthetic-private',
    first.writeTarget,
    true,
  ]);
  const privateSource = activePanel().querySelector('[aria-label="Key source private-voice-key"]')!;
  expect(privateSource.querySelector('[role=status]')?.textContent).toBe('Key saved.');
  expect(activePanel().querySelectorAll('section[aria-label^="Key source "]')).toHaveLength(3);
});

test('the account page warns that signing out leaves a running call', async () => {
  const app = fakes();
  app.auth = 'signed-in';
  await render(app);
  await click('Start conversation');
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  await click('Account & session');
  expect(get('Manage sign-in').getAttribute('href')).toBe('/auth/session');
  expect(activePanel().textContent).toContain('Opening this page ends your call.');
});

test('keys stay repairable while the profile cannot talk yet', async () => {
  const app = fakes();
  app.ports.api.setupStatus = () => Promise.resolve({ status: 'setup_required' });
  app.ports.env.route.go('/settings/api-keys');
  await render(app);
  expect(page()).toContain('saved-key');
});

test('a page that may not load says why', async () => {
  const app = fakes();
  app.ports.api.secrets = () => Promise.reject(new ApiError(401));
  await settings(app);
  await click('API keys');
  expect(get('Sign in to view these settings').getAttribute('href')).toBe(
    '/auth/login?returnTo=%2Fsettings%2Fapi-keys',
  );
  app.ports.api.secrets = () => Promise.reject(new ApiError(403));
  await click('Models');
  await click('API keys');
  expect(activePanel().textContent).toContain('This browser may not view these settings.');
  app.ports.api.secrets = () => Promise.resolve({ keys: [] });
  await click('Try again');
  expect(activePanel().textContent).toContain(
    'Open setup to choose your first voice provider and add its key.',
  );
});

test('running voice tools show readable labels, raw names and elapsed time after reconnect', async () => {
  const app = fakes();
  await render(app);
  await click('Import test');
  const startedAt = new Date(Date.now() - 15000).toISOString();
  const id = 'call_00000000000000000000000001' as import('@ovh/core/contracts').CallId;
  await push(() =>
    app.events().snapshot({
      ...snapshot(1),
      activeVoiceTools: [{ id, name: 'catalog__check_availability', startedAt }],
    }),
  );
  expect(named('Tasks, 1 running')).toBeDefined();
  if (!page().includes('Running voice tools')) await click('Tasks, 1 running');
  const list = document.querySelector('[aria-label="Running voice tools"]');
  expect(list?.querySelector('[title="catalog__check_availability"]')?.textContent).toBe(
    'catalog: check availability',
  );
  expect(list?.textContent).not.toContain('catalog__check_availability');
  expect(list?.textContent).toMatch(/1[5-9] s/);
  await push(() => app.env.tick());

  await push(() => app.events().event(record({ id, state: 'succeeded' })));
  expect(document.querySelector('[aria-label="Running voice tools"]')).toBeNull();
  await push(() =>
    app.events().event(
      record({
        id,
        state: 'running',
        data: { scope: 'live:fixture', name: 'read', input: null, startedAt },
      }),
    ),
  );
  expect(
    document.querySelector('[aria-label="Running voice tools"] [title="read"]')?.textContent,
  ).toBe('Read file');
});

test('search retries, pages with keyboard focus and opens a saved contribution without selecting it', async () => {
  const app = fakes();
  const id = conversationId(2);
  const items = app.histories[id]!;
  const conversation = {
    id,
    sessionId: parseId('ses', session(2)),
    title: 'Release notes',
    createdAt: items[0]!.time,
    lastActivityAt: items[1]!.time,
  };
  const first = {
    conversation: { ...conversation, conversationFolder: { id: 1, name: 'Website' } },
    kind: 'title' as const,
    time: items[0]!.time,
    preview: 'Write the notes · Done',
    snippet: { before: '', match: 'Release', after: ' notes' },
  };
  const second = {
    conversation,
    kind: 'voice' as const,
    sequence: 2,
    time: items[1]!.time,
    snippet: { before: '', match: 'Done', after: '' },
  };
  let fail = true;
  app.ports.api.searchConversations = (query, cursor) => {
    if (fail) return Promise.reject(new Error('Offline'));
    if (query === 'unmatched') return Promise.resolve({ hits: [] });
    return Promise.resolve(cursor ? { hits: [second] } : { hits: [first], nextCursor: '1:0' });
  };
  await render(app);
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search conversations"]')!;
  const enter = (value: string) =>
    push(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await enter('unmatched');
  expect(page()).toContain('Search could not be completed.');
  fail = false;
  await click('Try again');
  expect(page()).toContain('No matching titles or messages.');
  await enter('notes');
  expect(page()).toContain(first.preview);
  expect(page()).toContain('In inventory');
  expect(page()).toContain('Folder: Website');

  fail = true;
  get('Show more results').focus();
  await click('Show more results');
  expect(page()).toContain('Search could not be completed.');
  expect(document.activeElement).toBe(get('Try again'));
  fail = false;
  await click('Try again');
  const result = () =>
    [...document.querySelectorAll('section[aria-label="Search results"] li button')].at(-1)!;
  expect(document.activeElement).toBe(result());
  expect(result().textContent).toContain('Done');
  await push(() => (result() as HTMLButtonElement).click());
  const anchor = document.querySelector('#transcript-2')!;
  expect(document.activeElement).toBe(anchor);
  expect(anchor.textContent).toContain('Done');
  expect(app.log).not.toContain('resume');
  expect(app.log).not.toContain('start');

  app.ports.api.view = () => Promise.reject(new ApiError(404));
  await push(() => (result() as HTMLButtonElement).click());
  expect(page()).toContain('This search result is no longer available.');
  expect(named('Start call')).toBeUndefined();
  expect(document.activeElement?.getAttribute('role')).toBe('log');
  await click('Clear search');
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe('');
  expect(page()).toContain('Recent');
});

test('the header carries no title and a running call shows its duration once', async () => {
  const app = fakes();
  const id = conversationId(1);
  await app.ports.api.rename(id, 'Quarterly plan');
  let call: CallStatus['call'] = null;
  app.ports.api.callStatus = () => Promise.resolve({ call });
  app.ports.api.conversationUsage = () =>
    Promise.resolve({ ...usageReading, time: { ...usageReading.time, active: true } });
  await render(app);
  await click('Start conversation');
  call = {
    id: 'ongoing',
    conversationId: id,
    title: 'Quarterly plan',
    state: 'ready',
    durationSeconds: 30,
  };
  await push(app.env.refreshPage);
  expect(document.querySelector('header')?.textContent).not.toContain('Quarterly plan');
  expect(document.querySelector('header h1')).toBeNull();
  expect(document.querySelector('h1')?.textContent).toBe('Quarterly plan');
  // The total of all calls (0:12) stays out of sight until the details open.
  expect(page()).not.toContain('0:12');
  expect(document.querySelector('[role="log"]')?.textContent).not.toContain('Quarterly plan');
  const title = document.querySelector('h1')!;
  const log = document.querySelector('[role="log"]')!;
  // The title opens the history: it comes before the transcript in the same scrolling area.
  expect(title.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(title.closest('header')).toBeNull();
  // The call time sits in the header; the call bar has no status line.
  const durations = document.querySelectorAll('[aria-label="Call duration"]');
  expect(durations).toHaveLength(1);
  expect(durations[0]!.closest('header')).not.toBeNull();
  expect(durations[0]!.textContent).toBe('0:30');
  // Interrupt keeps its place in the call bar and the areas live in the header.
  expect(dockAction('Interrupt')).toBeDefined();
  expect(dockAction('More')).toBeUndefined();
  await click('Usage');
  // The cost panel shows no time: the running call's duration stays the one in the header.
  expect(page()).not.toContain('0:12');
  expect(page().replace(/\s/g, ' ')).toContain('USD 0.25');
  expect(document.querySelectorAll('[aria-label="Call duration"]')).toHaveLength(1);
  expect(page()).not.toContain('Total call time');
  expect(page()).not.toContain('All calls here');
  expect(page()).not.toContain('Your call is in another conversation');
});

test('the conversation menu in the head copies the link, renames and downloads', async () => {
  const app = fakes();
  const downloads: string[] = [];
  app.env.download = (_file, name) => downloads.push(name);
  await render(app);
  await click('Release notes');
  const menu = async (item: string) => {
    await openMenu(get('Conversation menu'));
    await click(item);
  };
  await menu('Copy link');
  expect(app.env.values.get('clipboard')).toBe(`http://localhost/c/${conversationId(2)}`);
  expect(page()).toContain('Link copied.');
  app.env.copy = () => Promise.reject(new Error('Blocked'));
  await menu('Copy link');
  expect(page()).toContain('Could not copy the link.');
  await menu('Download Markdown');
  expect(downloads).toHaveLength(1);
  const view = app.ports.api.view.bind(app.ports.api);
  app.ports.api.view = () => Promise.reject(new Error('Offline'));
  await menu('Download Markdown');
  expect(page()).toContain('Could not download. Try Download Markdown again.');
  app.ports.api.view = view;
  await menu('Rename');
  expect(document.querySelector<HTMLInputElement>('#conversation-title')?.value).toBe(
    'Release notes',
  );
  const field = document.querySelector<HTMLInputElement>('#conversation-title')!;
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      'Print run',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Save');
  expect(app.log).toContain('rename');
  expect(document.querySelector('h1')?.textContent).toBe('Print run');
  expect(named('Call time and cost')).toBeUndefined();
});

test('the call bar distinguishes an archived search hit from a same-title active call', async () => {
  const app = fakes([narrowQuery]);
  const archived = conversationId(2);
  const active = conversationId(1);
  const title = 'Release notes';
  await app.ports.api.rename(active, title);
  await app.ports.api.rename(archived, title);
  app.histories[active] = [entry(1, 3, 'user', 'In the active conversation')];
  app.ports.api.callStatus = () =>
    Promise.resolve({
      call: {
        id: 'active-call',
        conversationId: active,
        title,
        state: 'ready',
        durationSeconds: 30,
      },
    });
  const { conversation } = await app.ports.api.view(archived);
  app.ports.api.searchConversations = () =>
    Promise.resolve({
      hits: [
        {
          conversation: { ...conversation, archived: true },
          kind: 'voice',
          sequence: 2,
          time: conversation.lastActivityAt,
          snippet: { before: '', match: 'Done', after: '' },
        },
      ],
    });
  await render(app);
  await click('Show conversations');
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search conversations"]')!;
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Done');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const hit = document.querySelector<HTMLButtonElement>(
    'section[aria-label="Search results"] li button',
  )!;
  await push(() => hit.click());
  expect(document.activeElement?.id).toBe('transcript-2');
  expect(named('Close conversations')).toBeUndefined();
  const bar = document.querySelector('section[aria-label="Current call"]')!;
  expect(bar.textContent).toContain('Your call is in another conversation');
  expect(bar.textContent).not.toContain(title);
  await click('Go to call');
  expect(page()).toContain('In the active conversation');
  expect(bar.textContent).not.toContain('Your call is in another conversation');
  expect(named('Open call view')).toBeUndefined();
  expect(get('End call')).toBeDefined();
  expect(app.log.filter((line) => /^(resume|start|finish)/.test(line))).toEqual([]);
});

test('Device runs a local microphone check, reports the actual fallback and stops for a call', async () => {
  const app = fakes();
  app.env.store(microphoneKey, 'saved');
  const signals: AbortSignal[] = [];
  app.env.microphoneMeter = (signal) => {
    signals.push(signal);
    if (signals.length === 1) return Promise.reject(new DOMException('Refused', 'NotAllowedError'));
    return Promise.resolve({ deviceId: 'default-input', level: () => 0.4 });
  };
  await settings(app);
  await click('Device');
  await click('Test microphone');
  expect(page()).toContain('Microphone access was blocked');
  await click('Try microphone again');
  await push(app.env.tick);
  expect(page()).toContain('Testing the system default.');
  expect(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow')).toBe('40');
  await click('Stop microphone test');
  expect(signals[1]?.aborted).toBe(true);
  await click('Test microphone');
  await push(() => app.status('ready', 'active'));
  expect(signals[2]?.aborted).toBe(true);
  expect((get('Test microphone') as HTMLButtonElement).disabled).toBe(true);
  expect((get('Play test sound') as HTMLButtonElement).disabled).toBe(true);
  expect(activePanel().querySelector('[role=meter]')).toBeNull();
  expect(activePanel().textContent).not.toContain('Microphone off');
  expect(activePanel().textContent).toContain('End the call before testing the microphone.');
});

test('Device tests or stops the saved output and reports fallback and playback failure', async () => {
  const app = fakes();
  const signals: AbortSignal[] = [];
  const played = Promise.withResolvers<void>();
  app.env.outputs = {
    supported: () => true,
    list: () => Promise.resolve([{ deviceId: 'headset', label: 'Headset' }] as MediaDeviceInfo[]),
  };
  app.env.testOutput = (signal, route) => {
    signals.push(signal);
    if (signals.length === 1) {
      route('headset');
      return played.promise;
    }
    if (signals.length === 2) {
      route('');
      return played.promise;
    }
    if (signals.length === 3) return Promise.reject(new Error('Audio unavailable'));
    return Promise.resolve();
  };
  await settings(app);
  await click('Device');
  await choose('Audio output', 'device:headset');
  await click('Play test sound');
  expect(page()).not.toContain('could not be opened');
  await click('Stop test sound');
  expect(signals[0]?.aborted).toBe(true);
  await click('Play test sound');
  expect(page()).toContain('Playing on the system default.');
  await choose('Audio output', 'default');
  expect(signals[1]?.aborted).toBe(true);
  await click('Play test sound');
  expect(page()).toContain('The test sound could not play.');
  await click('Play test sound');
  expect(page()).not.toContain('The test sound could not play.');
  await push(app.env.hide);
  expect(get('Play test sound')).toBeDefined();
});

test('Call time limits save zero, explain their source, retry a failed write and restore inherited limits', async () => {
  const app = fakes();
  const initial = await app.ports.api.callLimits();
  initial.safetyCloseAfterSeconds.origin = 'global';
  app.ports.api.callLimits = () => Promise.resolve(initial);
  let failed = false;
  const saves: import('@ovh/core/contracts').CallLimitsInput[] = [];
  app.ports.api.saveCallLimits = (value) => {
    saves.push(value);
    if (!failed) {
      failed = true;
      return Promise.reject(new Error('Offline'));
    }
    const result = structuredClone(initial);
    for (const key of ['maxCallSeconds', 'safetyCloseAfterSeconds'] as const) {
      if (value[key] !== undefined) {
        result[key].seconds = value[key];
        result[key].origin = 'browser-settings';
      }
    }
    return Promise.resolve(result);
  };
  await settings(app);
  const form = activePanel().querySelector<HTMLFormElement>(
    'form[aria-labelledby=call-time-limits-heading]',
  )!;
  const [idle, total] = form.querySelectorAll('input');
  expect(form.textContent).toContain('Global configuration');
  expect(form.textContent).toContain('Built-in default');
  await push(() => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!;
    descriptor.set!.call(idle, '173');
    idle!.dispatchEvent(new Event('input', { bubbles: true }));
    descriptor.set!.call(total, '0');
    total!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await push(submit);
  expect(form.textContent).toContain('Call time limits could not be saved.');
  await push(submit);
  expect(saves.at(-1)).toEqual({ safetyCloseAfterSeconds: 173, maxCallSeconds: 0 });
  expect(form.textContent).toContain('Off · Working folder settings');
  await click('Use inherited limits');
  expect(saves.at(-1)).toEqual({});
  expect(form.textContent).toContain('7200 s · Built-in default');
});

test('Updates shows the running build during checks and saves the opt-out', async () => {
  const app = fakes();
  const later = app.env.later;
  let poll = () => {};
  app.env.later = (work, delay) => {
    if (delay !== 500) return later(work, delay);
    poll = work;
    return () => {
      poll = () => {};
    };
  };
  const enabled = { enabled: true, runningVersion: '0.9.0' };
  const available = {
    ...enabled,
    status: 'available',
    availableVersion: '0.10.0',
    instructions: 'Run ovh update, then restart.',
  } as const;
  let checks = 0;
  app.ports.api.updateSettings = () =>
    Promise.resolve(checks++ === 0 ? { ...enabled, status: 'checking' } : available);
  let saves = 0;
  app.ports.api.saveUpdateSettings = ({ enabled }) => {
    expect(enabled).toBe(false);
    return saves++ === 0
      ? Promise.reject(new Error('Save unavailable'))
      : Promise.resolve({ enabled, runningVersion: '0.9.0', status: 'disabled' });
  };
  await settings(app);
  await click('Access to this server');
  await click('MCP servers');
  expect(checks).toBe(0);
  await click('Updates');
  expect(page()).toContain('Running version 0.9.0');
  expect(page()).toContain('Checking for a newer release');
  await push(poll);
  expect(page()).toContain('Update available: 0.10.0');
  expect(page()).toContain('Run ovh update, then restart.');
  const checkbox = activePanel().querySelector<HTMLInputElement>('input[type=checkbox]')!;
  await push(() => checkbox.click());
  expect(page()).toContain('Update check setting could not be saved.');
  expect(checkbox.checked).toBe(true);
  await push(() => checkbox.click());
  expect(checkbox.checked).toBe(false);
  expect(page()).toContain('Update checks are off.');
  expect(page()).toContain('Running version 0.9.0');
  expect(checks).toBe(2);
});

test.each(['capture', 'denial'] as const)(
  'Device ignores a late microphone %s after the user stops the check',
  async (outcome) => {
    const app = fakes();
    const pending = Promise.withResolvers<{ level(): number }>();
    let signal: AbortSignal | undefined;
    app.env.microphoneMeter = (control) => {
      signal = control;
      return pending.promise;
    };
    await settings(app);
    await click('Device');
    await click('Test microphone');
    expect(activePanel().textContent).toContain('Allow microphone access in your browser.');
    await click('Stop microphone test');
    expect(signal?.aborted).toBe(true);
    await push(() => {
      if (outcome === 'capture') pending.resolve({ level: () => 0.9 });
      else pending.reject(new DOMException('Refused', 'NotAllowedError'));
    });
    await push(app.env.tick);
    expect(document.querySelector('[role=meter]')?.getAttribute('aria-valuenow')).toBe('0');
    expect(activePanel().textContent).toContain('Microphone off');
    expect(activePanel().textContent).not.toContain('Microphone access was blocked');
    expect(get('Test microphone')).toBeDefined();
  },
);

function costReading(
  preferences: CostWarningPreferences,
  includeDisabled = true,
  preferencesAvailable = true,
): CostWarnings {
  const { dailyUsd, monthlyUsd } = preferences;
  const from = '2026-12-15T00:00:00.000Z';
  return {
    preferences,
    preferencesAvailable,
    coverageSince: '2026-12-15T12:00:00.000Z',
    periods: (
      [
        {
          period: 'day',
          from,
          until: '2026-12-16T00:00:00.000Z',
          thresholdUsd: dailyUsd ?? null,
          reached: dailyUsd === 0.1,
          reportedUsd: 0.1,
          estimatedUsd: null,
          missing: { amount_unavailable: 1, model_usage_unconfirmed: 1 },
          externalSamples: 1,
        },
        {
          period: 'month',
          from: '2026-12-01T00:00:00.000Z',
          until: '2027-01-01T00:00:00.000Z',
          thresholdUsd: monthlyUsd ?? null,
          reached: monthlyUsd === 1,
          reportedUsd: null,
          estimatedUsd: null,
          missing: { other: 2 },
          externalSamples: 0,
        },
      ] as CostWarnings['periods']
    ).filter(({ thresholdUsd }) => includeDisabled || thresholdUsd !== null),
  };
}

async function changeCostField(label: string, value: string) {
  const input = [...document.querySelectorAll<HTMLInputElement>('input')].find((item) =>
    item.closest('label')?.textContent?.trim().startsWith(label),
  )!;
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('cost settings save and clear independent thresholds, and keep the draft after failed writes', async () => {
  const app = fakes();
  app.env.route.go('/settings/cost-warnings');
  let preferences: CostWarningPreferences = { timeZone: 'UTC' };
  const writes: CostWarningPreferences[] = [];
  let failure: Error | undefined;
  let slow: ReturnType<typeof Promise.withResolvers<CostWarnings>> | undefined;
  app.ports.api.costWarnings = (includeDisabled) =>
    slow?.promise ?? Promise.resolve(costReading(preferences, includeDisabled));
  app.ports.api.saveCostWarnings = (value) => {
    if (failure) return Promise.reject(failure);
    writes.push(value);
    preferences = value;
    return Promise.resolve(costReading(value));
  };
  await render(app);
  expect(page()).toContain('Daily warning off');
  expect(page()).toContain('Monthly warning off');
  expect(document.querySelectorAll('datalist option[value=UTC]')).toHaveLength(1);
  expect(page()).toContain('Recording started after this period began.');
  expect(page()).toContain('Provider-reported');
  expect(page()).toContain('Price unavailable (1)');
  expect(page()).toContain('Model usage confirmation pending (1)');
  expect(page()).toContain('Cost evidence missing (2)');
  expect(page()).toContain('Billed separately by agents (1)');
  await click('Save cost warnings');
  expect(writes).toEqual([]);

  await changeCostField('Time zone', 'Europe/Berlin');
  await changeCostField('Daily warning (USD)', '0.1');
  await changeCostField('Monthly warning (USD)', '2');
  failure = new ApiError(400);
  await click('Save cost warnings');
  expect(page()).toContain('Enter a named time zone');
  failure = new Error('Offline');
  await click('Save cost warnings');
  expect(page()).toContain('Cost warnings could not be saved.');
  failure = undefined;

  slow = Promise.withResolvers<CostWarnings>();
  await push(app.env.tick);
  await click('Save cost warnings');
  await push(() => slow!.resolve(costReading({ timeZone: 'UTC' })));
  expect(writes).toEqual([{ timeZone: 'Europe/Berlin', dailyUsd: 0.1, monthlyUsd: 2 }]);
  expect(page()).toContain('(reached)');
  expect(page()).not.toContain('Daily warning off');
  slow = undefined;
  await changeCostField('Daily warning (USD)', '');
  await click('Save cost warnings');
  expect(writes.at(-1)).toEqual({ timeZone: 'Europe/Berlin', monthlyUsd: 2 });
  expect(page()).toContain('Daily warning off');
  expect(page()).not.toContain('Monthly warning off');
});

test('cost warnings coalesce refreshes, keep the same notice on repeats, and recover from read failure', async () => {
  const app = fakes();
  let visible = false;
  app.env.pageVisible = () => visible;
  let pending = Promise.withResolvers<CostWarnings>();
  let next = () => pending.promise;
  const observed: AbortSignal[] = [];
  app.ports.api.costWarnings = (_includeDisabled, signal) => {
    observed.push(signal!);
    return next();
  };
  await render(app);
  expect(observed).toHaveLength(0);
  visible = true;
  await push(app.env.tick);
  await push(app.env.tick);
  expect(observed).toHaveLength(1);
  const daily: CostWarningPreferences = { timeZone: 'UTC', dailyUsd: 0.1 };
  const both: CostWarningPreferences = { ...daily, monthlyUsd: 1 };
  await push(() => pending.resolve(costReading(daily, false)));
  expect(page()).toContain('Daily cost warning threshold reached.');
  expect(page()).toContain('Some usage is missing cost evidence.');
  const findWarning = () =>
    [...document.querySelectorAll('[role=status] p')].find((node) =>
      node.textContent.includes('threshold reached'),
    );
  const first = findWarning();
  next = () => Promise.resolve(costReading(daily, false));
  await push(app.env.tick);
  expect(findWarning()).toBe(first);
  next = () => Promise.resolve(costReading(both));
  await push(app.env.tick);
  expect(page()).toContain('Daily and monthly cost warning thresholds reached.');
  next = () => Promise.reject(new Error('Offline'));
  await push(app.env.tick);
  expect(page()).toContain('Cost warnings are unavailable.');
  expect(page()).not.toContain('thresholds reached.');
  next = () => Promise.resolve(costReading(both));
  await push(app.env.tick);
  await click('View cost warnings');
  expect(app.env.route.path()).toBe('/settings/cost-warnings');
  expect(observed[0]?.aborted).toBe(true);
  next = () => Promise.reject(new Error('Offline'));
  await push(app.env.tick);
  expect(page()).toContain('Showing the last available cost report.');
  next = () => Promise.reject(new ApiError(403));
  await push(app.env.tick);
  expect(page()).not.toContain('Recorded usage');
  expect(page()).toContain('This browser may not view these settings.');
  next = () => Promise.resolve(costReading({ timeZone: 'UTC' }, true, false));
  await click('Try again');
  expect(page()).toContain('Saved cost warnings could not be read.');
  pending = Promise.withResolvers<CostWarnings>();
  next = () => pending.promise;
  await push(app.env.tick);
  const last = observed.at(-1);
  await push(() => app.env.route.go('/'));
  expect(last?.aborted).toBe(true);
  await push(() => pending.reject(new Error('Closed settings request')));
});

/** A connection whose call has nothing to choose, so the panel opens on the text choice. */
function withoutVoiceList(initial: LiveSettings) {
  const descriptor = initial.adapters[0]!.descriptor;
  descriptor.settings = descriptor.settings.filter(({ key }) => key !== 'voice');
}

function conversationPickerFixture(app: Fakes) {
  const { initial, saves } = voiceSettings(app);
  withoutVoiceList(initial);
  const roles = roleSettings();
  roles.dispatcher!.catalog = 'ready';
  roles.dispatcher!.choices = roles.dispatcher!.choices.map((choice) => ({
    ...choice,
    available: true,
  }));
  initial.modelRoles = roles;
  initial.typedInput = { direct: false, model: 'text-default', selectable: true };
  const choices = new Map<string, string>();
  const writes: { id: string; model: string | null }[] = [];
  const read = (id: string) =>
    Promise.resolve({
      model: choices.get(id) ?? 'text-default',
      defaultModel: 'text-default',
      selectable: true,
      ...(choices.has(id) ? { override: choices.get(id)! } : {}),
    });
  app.ports.api.conversationTextModel = read;
  app.ports.api.saveConversationTextModel = async (id, model) => {
    writes.push({ id, model });
    if (model === null) choices.delete(id);
    else choices.set(id, model);
    return read(id);
  };
  return { initial, saves, choices, writes };
}

async function composerText(text: string) {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label=Message]')!;
  await push(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function closeTextPicker() {
  await push(() =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    ),
  );
}

test('Messages offers a reasoning effort only when the model supports one and saves it per conversation', async () => {
  const app = fakes();
  conversationPickerFixture(app);
  const efforts = new Map<string, string>();
  const supported = { value: true };
  const writes: { id: string; effort: string | null }[] = [];
  const read = (id: string) =>
    Promise.resolve({
      model: 'text-default',
      defaultModel: 'text-default',
      selectable: true,
      ...(supported.value ? { efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' } : {}),
      ...(efforts.has(id) ? { reasoningEffort: efforts.get(id)! } : {}),
    });
  app.ports.api.conversationTextModel = read;
  app.ports.api.saveConversationTextEffort = async (id, effort) => {
    writes.push({ id, effort });
    if (effort === null) efforts.delete(id);
    else efforts.set(id, effort);
    return read(id);
  };
  await render(app);
  await click('Release notes');
  await click('Model and reasoning');
  expect(page()).toContain('Thinking');
  expect(reasonSelect('Text thinking').textContent).toContain('Medium');
  expect(page()).not.toContain('Use default');
  await chooseFrom(reasonSelect('Text thinking'), 'high');
  expect(writes).toEqual([{ id: conversationId(2), effort: 'high' }]);
  expect(reasonSelect('Text thinking').textContent).toContain('High');
  await chooseFrom(reasonSelect('Text thinking'), 'medium');
  expect(writes.at(-1)).toEqual({ id: conversationId(2), effort: null });
  await closeTextPicker();
  supported.value = false;
  await click('Import test');
  await click('Model and reasoning');
  expect(page()).not.toContain('Thinking');
  await closeTextPicker();
});

test('Home text choice is applied before the first message and remains local to its conversation', async () => {
  const app = fakes();
  const f = conversationPickerFixture(app);
  await render(app);
  await click('Model and reasoning');
  await chooseFrom(reasonSelect('Text model'), 'text-other');
  expect(f.writes).toEqual([]);
  expect(app.log).not.toContain('create');
  expect(f.saves).toEqual([]);
  await closeTextPicker();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Model and reasoning');
  await composerText('First message');
  await click('Send');
  expect(f.writes).toEqual([{ id: conversationId(1), model: 'text-other' }]);
  expect(app.sent).toEqual([{ text: 'First message' }]);
  expect(get('Model and reasoning').textContent).toContain('Text other');
  await click('Release notes');
  expect(get('Model and reasoning').textContent).toContain('Text default');
  await click('Model and reasoning');
  await chooseFrom(reasonSelect('Text model'), 'text-other');
  await closeTextPicker();
  expect(f.writes.at(-1)).toEqual({ id: conversationId(2), model: 'text-other' });
  await click('Import test');
  await click('Model and reasoning');
  await chooseFrom(reasonSelect('Text model'), 'text-default');
  await closeTextPicker();
  expect(f.writes.at(-1)).toEqual({ id: conversationId(1), model: null });
  expect(f.choices.get(conversationId(2))).toBe('text-other');
  expect(f.saves).toEqual([]);
});

test('Home offers the thinking level and saves it with the new conversation', async () => {
  const app = fakes();
  const f = conversationPickerFixture(app);
  const efforts: { id: string; effort: string | null }[] = [];
  app.ports.api.saveConversationTextEffort = (id, effort) => {
    efforts.push({ id, effort });
    return Promise.resolve({
      model: 'text-default',
      defaultModel: 'text-default',
      selectable: true,
    });
  };
  await render(app);
  await click('Model and reasoning');
  expect(page()).toContain('Thinking');
  expect(page()).not.toContain('Use default');
  expect(reasonSelect('Text thinking').textContent).toContain('Low');
  await chooseFrom(reasonSelect('Text thinking'), 'high');
  expect(efforts).toEqual([]);
  expect(f.writes).toEqual([]);
  await closeTextPicker();
  await composerText('First message');
  await click('Send');
  expect(efforts).toEqual([{ id: conversationId(1), effort: 'high' }]);
});

test('Home drops a pending thinking level that the next model does not support', async () => {
  const app = fakes();
  const f = conversationPickerFixture(app);
  const order: string[] = [];
  app.ports.api.saveConversationTextEffort = (_id, effort) => {
    order.push('effort:' + effort);
    return Promise.resolve({ model: 'text-other', selectable: true, defaultModel: 'text-default' });
  };
  const model = app.ports.api.saveConversationTextModel.bind(app.ports.api);
  app.ports.api.saveConversationTextModel = (id, value) => {
    order.push('model:' + value);
    return model(id, value);
  };
  await render(app);
  await click('Model and reasoning');
  await chooseFrom(reasonSelect('Text thinking'), 'high');
  await chooseFrom(reasonSelect('Text model'), 'text-other');
  await closeTextPicker();
  await composerText('First message');
  await click('Send');
  expect(order).toEqual(['model:text-other']);
  expect(f.writes).toEqual([{ id: conversationId(1), model: 'text-other' }]);
});

test('starting without a text choice never writes text preferences even when that route fails', async () => {
  const app = fakes();
  voiceSettings(app);
  let writes = 0;
  app.ports.api.saveConversationTextModel = () => {
    writes++;
    return Promise.reject(new Error('No text connection'));
  };
  await render(app);
  await click('Start conversation');
  expect(named('End call')).toBeDefined();
  expect(writes).toBe(0);
  await click('End call');
  await click('New conversation');
  await composerText('Use the configured connection');
  await click('Send');
  expect(app.sent).toHaveLength(1);
  expect(writes).toBe(0);
});

test('a failed empty catalog on Home stays reachable for retry and preserves the current text choice', async () => {
  const app = fakes();
  const f = conversationPickerFixture(app);
  f.initial.modelRoles!.dispatcher!.choices = [];
  f.initial.modelRoles!.dispatcher!.catalog = 'unchecked';
  const gate = Promise.withResolvers<LiveSettings>();
  const requests: { catalog: boolean | undefined; refresh: boolean | undefined }[] = [];
  let next = () => gate.promise;
  app.ports.api.liveSettings = (catalog, refresh) => {
    requests.push({ catalog, refresh });
    return catalog ? next() : Promise.resolve(f.initial);
  };
  await render(app);
  expect(requests.some(({ catalog }) => catalog)).toBe(false);
  await click('Model and reasoning');
  expect(page()).toContain('Loading models');
  const unavailable = structuredClone(f.initial);
  unavailable.modelRoles!.dispatcher!.catalog = 'unavailable';
  await push(() => gate.resolve(unavailable));
  expect(page()).toContain('Couldn’t load the model list');
  await closeTextPicker();
  expect(get('Model and reasoning').textContent).toContain('text-default');
  await click('Model and reasoning');
  const empty = structuredClone(f.initial);
  empty.modelRoles!.dispatcher!.catalog = 'ready';
  next = () => Promise.resolve(empty);
  await click('Try again');
  expect(requests.at(-1)).toEqual({ catalog: true, refresh: true });
  expect(page()).toContain('No alternative text models are available');
  expect(get('Model and reasoning').textContent).toContain('text-default');
  expect(f.writes).toEqual([]);
});

test('a late conversation text read cannot replace the choice in another viewed conversation', async () => {
  const app = fakes();
  conversationPickerFixture(app);
  const late = Promise.withResolvers<import('@ovh/core/contracts').ConversationTextModelSettings>();
  app.ports.api.conversationTextModel = (id) =>
    id === conversationId(1)
      ? late.promise
      : Promise.resolve({
          model: 'second-model',
          defaultModel: 'text-default',
          override: 'second-model',
          selectable: true,
        });
  await render(app);
  await click('Import test');
  await click('Release notes');
  expect(get('Model and reasoning').textContent).toContain('second-model');
  await push(() => late.resolve({ model: 'wrong-conversation', selectable: true }));
  expect(get('Model and reasoning').textContent).not.toContain('wrong-conversation');
});

test('adapter text catalog failure keeps retry and the effective model visible without a dispatcher', async () => {
  const app = fakes();
  reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  app.ports.api.liveSettings = async (catalog) => {
    const next = structuredClone(await read(false));
    next.typedInput = { direct: false, model: 'gpt-6-luna', selectable: true };
    if (catalog) {
      next.adapters[0]!.catalog = 'unavailable';
      delete next.adapters[0]!.descriptor.settings.find(({ key }) => key === 'responsesModel')!
        .options;
    }
    return next;
  };
  await render(app);
  await click('Model and reasoning');
  // The failed list opens its own section, so no tap is needed.
  const text = document.querySelector('[role=dialog] section[aria-label="Text"]')!;
  expect(text.textContent).toContain('Couldn’t load the model list');
  expect(text.textContent).toContain('Try again');
  expect(text.textContent).not.toContain('No alternative text models are available');
  expect(text.textContent).toContain('gpt-6-luna');
  await closeTextPicker();
  expect(get('Model and reasoning').textContent).toContain('gpt-6-luna');
});

test('Home shows a fixed text connection as text even if its model role has a retained current choice', async () => {
  const app = fakes();
  const { initial } = voiceSettings(app);
  withoutVoiceList(initial);
  const roles = roleSettings();
  roles.dispatcher!.choices = [roles.dispatcher!.choices[0]!];
  roles.dispatcher!.catalog = 'unchecked';
  initial.modelRoles = roles;
  initial.typedInput = { direct: false, model: 'text-default' };
  await render(app);
  expect(page()).toContain('Text default');
  expect(get('Model and reasoning').textContent).toContain('Text default');
});

for (const explicit of [false, true]) {
  test(`saved text defaults refresh the composer while preserving an explicit choice (${explicit})`, async () => {
    const app = fakes();
    const f = conversationPickerFixture(app);
    const roles = f.initial.modelRoles!;
    roles.titles.selected = 'off';
    if (explicit) f.choices.set(conversationId(1), 'conversation-fixed');
    app.ports.api.conversationTextModel = () =>
      Promise.resolve({
        model: explicit ? 'conversation-fixed' : roles.dispatcher!.model,
        defaultModel: roles.dispatcher!.model,
        ...(explicit ? { override: 'conversation-fixed' } : {}),
        selectable: true,
      });
    const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
    app.ports.api.saveLiveSettings = (input) => {
      const model = input.modelRoles?.dispatcher?.model;
      if (model) {
        roles.dispatcher = { ...roles.dispatcher!, model, overrides: { model } };
        f.initial.typedInput!.model = model;
      }
      // The server announces the saved change to every page, this one included.
      app.events().event({ ...record({}), type: 'config.changed', seq: 900 });
      return save(input);
    };
    await render(app);
    await click('Import test');
    await openMenu(get('Settings'));
    await click('Voice and preferences');
    await choose('Text model selection', 'text-other');
    await choose('Text model reasoning effort', 'max');
    await click('Save text model settings');
    expect(roles.dispatcher!.model).toBe('text-other');
    await click('Back to app');
    expect(get('Model and reasoning').textContent).toContain(
      explicit ? 'conversation-fixed' : 'Text other',
    );
    await click('Model and reasoning');
    expect(reasonSelect('Text model').textContent).toContain(
      explicit ? 'conversation-fixed' : 'Text other',
    );
    expect(f.writes).toEqual([]);
  });
}

test('conversation choice read and save failures preserve the effective model and recover explicitly', async () => {
  const app = fakes();
  const f = conversationPickerFixture(app);
  const read = app.ports.api.conversationTextModel.bind(app.ports.api);
  const save = app.ports.api.saveConversationTextModel.bind(app.ports.api);
  app.ports.api.conversationTextModel = () => Promise.reject(new Error('Connection lost'));
  await render(app);
  await click('Import test');
  await click('Model and reasoning');
  expect(page()).toContain('Text choice could not be loaded');
  app.ports.api.conversationTextModel = read;
  await click('Try again');
  expect(page()).not.toContain('Text choice could not be loaded');
  for (const error of [
    new Error('Network failed'),
    new ApiError(400, 'Configured effort is incompatible'),
  ]) {
    app.ports.api.saveConversationTextModel = () => Promise.reject(error);
    await chooseFrom(reasonSelect('Text model'), 'text-other');
    expect(page()).toContain(
      error instanceof ApiError ? error.reason! : 'Text choice could not be saved',
    );
    expect(get('Model and reasoning').textContent).toContain('Text default');
    expect(f.choices.has(conversationId(1))).toBe(false);
    await click('Try again');
  }
  app.ports.api.saveConversationTextModel = save;
  await chooseFrom(reasonSelect('Text model'), 'text-other');
  expect(get('Model and reasoning').textContent).toContain('Text other');
  expect(f.saves).toEqual([]);
});

test('summaries require an explicit save and keep model titles independently available', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const roles = roleSettings();
  roles.summaries = 'off';
  roles.summaryEnablement = {
    enabled: false,
    inherited: false,
    overridden: false,
    available: true,
  };
  roles.titles = { ...roles.titles, selected: 'off', inherited: 'off' };
  initial.modelRoles = roles;
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  app.ports.api.saveLiveSettings = (input) => {
    const summaries = input.modelRoles?.summaries;
    if (summaries !== undefined)
      roles.summaryEnablement = {
        ...roles.summaryEnablement!,
        enabled: summaries ?? false,
        overridden: summaries !== null,
      };
    return save(input);
  };
  await settings(app);
  expect(saves).toHaveLength(0);
  expect(combo('Conversation summaries').dataset['value']).toBe('off');
  await choose('Conversation titles', 'summary');
  expect(saves).toHaveLength(0);
  await click('Save title setting');
  expect(saves.at(-1)).toEqual({ modelRoles: { titles: 'summary' } });
  await choose('Conversation summaries', 'on');
  expect(saves).toHaveLength(1);
  await click('Save summary setting');
  expect(saves.at(-1)).toEqual({ modelRoles: { summaries: true } });
  await choose('Conversation summaries', 'off');
  await click('Save summary setting');
  expect(saves.at(-1)).toEqual({ modelRoles: { summaries: false } });
  await click('Reset summary setting');
  expect(saves.at(-1)).toEqual({ modelRoles: { summaries: null } });
  roles.summaryEnablement = {
    enabled: false,
    inherited: false,
    overridden: false,
    available: false,
    problem: 'The summary API key is unavailable.',
  };
  await click('Voice & audio');
  await click('Models');
  expect(activePanel().textContent).toContain('The summary API key is unavailable.');
});

test('typed call delivery appears only beside text replies and respects adapter visibility', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  initial.modelRoles = roleSettings();
  const adapter = initial.adapters[0]!;
  adapter.descriptor.settings.push({
    ...field('typedInput', 'Typed messages during a call', ['live', 'text-model']),
    visibleWhen: { key: 'transport', value: 'websocket' },
  });
  adapter.values['transport'] = 'websocket';
  adapter.values['typedInput'] = 'live';
  await settings(app);
  expect(
    activePanel().querySelectorAll('[aria-label="Typed messages during a call"]'),
  ).toHaveLength(1);
  expect(
    combo('Typed messages during a call').closest('[aria-label="Model roles"]'),
  ).not.toBeNull();
  await choose('Typed messages during a call', 'text-model');
  expect(saves.at(-1)?.adapters?.['gpt-live']?.values['typedInput']).toBe('text-model');
  await click('Voice & audio');
  expect(activePanel().textContent).not.toContain('Typed messages during a call');
  adapter.values['transport'] = 'webrtc';
  await click('Models');
  expect(activePanel().querySelector('[aria-label="Typed messages during a call"]')).toBeNull();
});

test('shared background access is named once and separate access changes only after saving', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const roles = roleSettings();
  roles.summaryEnablement = {
    enabled: false,
    inherited: false,
    overridden: false,
    available: true,
    credentialSource: 'dispatcher',
    credentialChoices: [
      { source: 'dispatcher', available: true, sharedWith: ['voice', 'summary'] },
    ],
  };
  initial.modelRoles = roles;
  await settings(app);
  expect(activePanel().querySelector('[aria-label="Summary and title connection"]')).toBeNull();
  expect(activePanel().textContent).toContain('Shared connection (text + voice)');
  expect(saves).toHaveLength(0);
  roles.summaryEnablement = {
    ...roles.summaryEnablement,
    available: false,
    credentialChoices: [
      { source: 'dispatcher', available: false },
      { source: 'voice', available: true },
    ],
  };
  await click('Voice & audio');
  await click('Models');
  await choose('Summary and title connection', 'voice');
  expect(saves).toHaveLength(0);
  await click('Save background connection');
  expect(saves.at(-1)).toEqual({
    modelRoles: {
      summary: {
        model: 'summary-next',
        reasoningEffort: 'high',
        credentialSource: 'voice',
      },
    },
  });
});

test('summary model effort saves and model reset preserve an explicitly chosen billing connection', async () => {
  const app = fakes();
  const { initial, saves } = voiceSettings(app);
  const roles = roleSettings();
  roles.summary!.overrides = { ...roles.summary!.overrides, credentialSource: 'voice' };
  roles.summaryEnablement = {
    enabled: true,
    inherited: false,
    overridden: true,
    available: true,
    credentialSource: 'voice',
    credentialChoices: [
      { source: 'dispatcher', available: true },
      { source: 'voice', available: true },
    ],
  };
  initial.modelRoles = roles;
  await settings(app);
  expect(combo('Summary and title connection').dataset['value']).toBe('voice');
  await choose('Summary model reasoning effort', 'low');
  await click('Save summary model settings');
  expect(saves.at(-1)).toEqual({
    modelRoles: {
      summary: {
        model: 'summary-next',
        reasoningEffort: 'low',
        credentialSource: 'voice',
      },
    },
  });
  await click('Reset summary model settings');
  expect(saves.at(-1)).toEqual({ modelRoles: { summary: { credentialSource: 'voice' } } });
  expect(combo('Summary and title connection').dataset['value']).toBe('voice');
});

test('model catalog retains an unavailable saved ID visibly without offering it as a menu choice', async () => {
  const app = fakes();
  const { initial } = voiceSettings(app);
  const roles = roleSettings();
  roles.titles.selected = 'off';
  Object.assign(roles.dispatcher!.choices[0]!, { available: false });
  initial.modelRoles = roles;
  await settings(app);
  expect(combo('Text model selection').textContent).toContain('Text default (configured default)');
  await openMenu(combo('Text model selection'));
  expect(document.querySelector('[role="option"][data-value="text-default"]')).toBeNull();
  expect(document.querySelector('[role="option"][data-value="text-other"]')).not.toBeNull();
});

test('a conversation has its own address: opening pushes it, back and forward only change the view', async () => {
  const app = fakes();
  const saved: string[] = [];
  app.ports.api.saveConversationTextModel = (id) => {
    saved.push(id);
    return Promise.resolve({ selectable: true });
  };
  await render(app);
  expect(app.env.route.path()).toBe('/');
  await click('Release notes');
  expect(app.env.route.path()).toBe(`/c/${conversationId(2)}`);
  expect(page()).toContain('Write the notes');
  await click('Import test');
  expect(app.env.route.path()).toBe(`/c/${conversationId(1)}`);
  await push(() => app.env.route.pop());
  expect(app.env.route.path()).toBe(`/c/${conversationId(2)}`);
  expect(page()).toContain('Write the notes');
  await push(() => app.env.route.pop());
  expect(app.env.route.path()).toBe('/');
  expect(page()).toContain('What can I do for you?');
  await push(() => app.env.route.forward());
  await push(() => app.env.route.forward());
  expect(app.env.route.path()).toBe(`/c/${conversationId(1)}`);
  // Moving through history reads only: nothing was resumed, started, ended or saved.
  expect(app.log.filter((line) => /^(resume|finish|create)/.test(line))).toEqual([]);
  expect(saved).toEqual([]);
});

test('an address opens its conversation without activating anything', async () => {
  const app = fakes();
  const saved: string[] = [];
  app.ports.api.saveConversationTextModel = (id) => {
    saved.push(id);
    return Promise.resolve({ selectable: true });
  };
  app.env.route.replace(`/c/${conversationId(2)}`);
  await render(app);
  expect(page()).toContain('Write the notes');
  expect(app.log.filter((line) => /^(resume|finish|create)/.test(line))).toEqual([]);
  expect(saved).toEqual([]);
  expect(named('End call')).toBeUndefined();
});

test('a call keeps running when another conversation is opened and closed again by address', async () => {
  const app = fakes();
  await render(app);
  await click('Start conversation');
  await click('Release notes');
  expect(app.env.route.path()).toBe(`/c/${conversationId(2)}`);
  expect(page()).toContain('Your call is in another conversation');
  await push(() => app.env.route.pop());
  expect(app.log).not.toContain('finish');
  expect(get('End call')).toBeDefined();
});

test('an unknown, deleted, foreign or unreadable address shows one quiet page', async () => {
  const shown: string[] = [];
  for (const [path, failure] of [
    [`/c/${conversationId(7)}`, new ApiError(404)],
    [`/c/${conversationId(8)}`, new ApiError(403)],
    ['/c/not-an-id', undefined],
  ] as const) {
    const app = fakes();
    const requested: string[] = [];
    const view = app.ports.api.view.bind(app.ports.api);
    app.ports.api.view = (id, options) => {
      requested.push(id);
      return failure ? Promise.reject(failure) : view(id, options);
    };
    app.env.route.replace(path);
    await render(app);
    shown.push(page().replace(/Recent.*$/, ''));
    expect(page()).toContain('This conversation isn’t available');
    expect(named('Start a new conversation')).toBeDefined();
    expect(document.querySelector('textarea')).toBeNull();
    expect(named('Start call')).toBeUndefined();
    if (!failure) expect(requested).toEqual([]);
    await click('Start a new conversation');
    expect(app.env.route.path()).toBe('/');
    expect(page()).toContain('What can I do for you?');
    await act(async () => {
      unmount();
      await Promise.resolve();
    });
    document.body.innerHTML = '';
  }
  // The pages are the same, so none of the cases tells whether a conversation exists.
  expect(new Set(shown).size).toBe(1);
});

test('a forbidden address drops what was shown before and a lost session offers sign-in', async () => {
  const app = fakes();
  const view = app.ports.api.view.bind(app.ports.api);
  let failure: ApiError | undefined;
  app.ports.api.view = (id, options) => (failure ? Promise.reject(failure) : view(id, options));
  await render(app);
  await click('Release notes');
  expect(page()).toContain('Write the notes');
  failure = new ApiError(403);
  await click('Import test');
  await push(() => app.env.route.pop());
  expect(page()).toContain('This conversation isn’t available');
  expect(page()).not.toContain('Write the notes');
  failure = new ApiError(401);
  await click('Import test');
  expect(page()).toContain('Sign in to open this conversation');
  await click('Sign in');
  expect([app.env.route.path(), app.env.route.search()]).toEqual([
    '/auth/login',
    `?returnTo=${encodeURIComponent(`/c/${conversationId(1)}`)}`,
  ]);
});

test('Copy link puts only the public ID in the link', async () => {
  const app = fakes();
  await render(app);
  await openOptions('Release notes');
  await click('Copy link');
  expect(app.env.values.get('clipboard')).toBe(`http://localhost/c/${conversationId(2)}`);
  expect(page()).toContain('Link copied.');
  app.env.copy = () => Promise.reject(new Error('Blocked'));
  await openOptions('Release notes');
  await click('Copy link');
  expect(page()).toContain('Could not copy the link.');
});

test('settings keep the conversation in the address and leaving returns to it', async () => {
  const app = fakes();
  await render(app);
  await click('Release notes');
  const path = `/c/${conversationId(2)}`;
  await openMenu(get('Settings'));
  await click('Voice and preferences');
  expect(app.env.route.path()).toBe('/settings');
  await click('Back to app');
  expect(app.env.route.path()).toBe(path);
  expect(page()).toContain('Write the notes');
});

test('a late answer to a delete leaves the view the reader moved to', async () => {
  const app = fakes();
  const release = Promise.withResolvers<void>();
  const remove = app.ports.api.remove.bind(app.ports.api);
  app.ports.api.remove = async (id) => {
    await release.promise;
    return remove(id);
  };
  await render(app);
  await click('Release notes');
  await openOptions('Release notes');
  await click('Delete');
  await click('Delete');
  await click('Import test');
  const opened = `/c/${conversationId(1)}`;
  expect(app.env.route.path()).toBe(opened);
  await push(() => release.resolve());
  expect(app.env.route.path()).toBe(opened);
  expect(page()).toContain('Import test');
});

function longHistory(app: Fakes, count = 120) {
  const id = conversationId(2);
  app.histories[id] = Array.from({ length: count }, (_, index) => ({
    ...entry(2, index + 1, index % 2 ? 'assistant' : 'user', `Entry ${index + 1}.`),
    origin: 'typed' as const,
  }));
  return id;
}
const reads = (app: Fakes) => app.log.filter((line) => line === 'view').length;
const viewport = () => document.querySelector<HTMLElement>('.fade-top')!;
/** A wheel toward older messages. At the very top nothing else follows it. */
const wheelUp = (deltaY = -40) =>
  push(() => viewport().dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true })));
function touch(type: string, ...at: number[]) {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, 'touches', { value: at.map((clientY) => ({ clientY })) });
  return push(() => viewport().dispatchEvent(event));
}
/** The DOM here has no layout, so a test says how tall the area and its content are. */
function sized(scrollHeight: number, clientHeight: number) {
  Object.defineProperties(viewport(), {
    scrollHeight: { configurable: true, value: scrollHeight },
    clientHeight: { configurable: true, value: clientHeight },
  });
}
const scrollTo = (top: number) =>
  push(() => {
    viewport().scrollTop = top;
    viewport().dispatchEvent(new Event('scroll'));
  });

test('a long conversation opens on its newest entries with one read and loads older ones on request', async () => {
  const app = fakes();
  const id = longHistory(app);
  const { conversationPath } = await import('../../apps/web/platform/paths');
  // A link opens the conversation, and the stream's first snapshot arrives while it loads.
  app.env.route.view(conversationPath(id), 'replace');
  await render(app);
  expect(reads(app)).toBe(1);
  expect(page()).toContain('Entry 120.');
  expect(page()).toContain('Entry 71.');
  expect(page()).not.toContain('Entry 70.');
  await click('Earlier messages');
  expect(page()).toContain('Entry 21.');
  expect(page()).toContain('Entry 120.');
  await click('Earlier messages');
  expect(page()).toContain('Entry 1.');
  expect(named('Earlier messages')).toBeUndefined();
});

test('scrolling near the top loads older entries, one read at a time, and a failed read can retry', async () => {
  const app = fakes();
  longHistory(app);
  await render(app);
  await click('Release notes');
  let release = () => {};
  const view = app.ports.api.view.bind(app.ports.api);
  app.ports.api.view = (id, options) =>
    new Promise((resolve, reject) => {
      release = () => void view(id, options).then(resolve, reject);
    });
  await wheelUp();
  await wheelUp();
  expect(page()).toContain('Loading earlier messages…');
  await push(release);
  expect(page()).toContain('Entry 21.');
  app.ports.api.view = view;
  app.fail.add('view');
  await wheelUp();
  expect(page()).toContain('Couldn’t load earlier messages.');
  expect(page()).toContain('Entry 21.');
  app.fail.delete('view');
  await click('Try again');
  expect(page()).toContain('Entry 1.');
  expect(page()).not.toContain('Couldn’t load earlier messages.');
});

test('only the reader moving up within a screen of the start loads older entries', async () => {
  const app = fakes();
  longHistory(app, 200);
  await render(app);
  await click('Release notes');
  sized(4000, 300);
  // A position that the page sets itself asks for nothing.
  await scrollTo(1000);
  await scrollTo(100);
  expect(reads(app)).toBe(1);
  await scrollTo(1000);
  await push(() => viewport().dispatchEvent(new Event('pointerdown', { bubbles: true })));
  // Down, and up but far from the start.
  await wheelUp(40);
  await scrollTo(1200);
  await scrollTo(900);
  expect(reads(app)).toBe(1);
  await scrollTo(200);
  expect(reads(app)).toBe(2);
  // The page that came in locks the next one until the reader acts again.
  await scrollTo(100);
  expect(reads(app)).toBe(2);
  await push(() =>
    viewport().dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true })),
  );
  await scrollTo(50);
  expect(reads(app)).toBe(3);
});

test('a finger dragging down at the top loads older entries once it lifts', async () => {
  const app = fakes();
  longHistory(app, 200);
  await render(app);
  await click('Release notes');
  await touch('touchstart', 100);
  await touch('touchmove', 90);
  expect(reads(app)).toBe(1);
  await touch('touchmove', 130);
  expect(page()).toContain('Loading earlier messages…');
  await touch('touchend');
  expect(page()).toContain('Entry 131.');
  await touch('touchstart', 100);
  await touch('touchcancel');
});

test('older entries come by themselves while the messages do not fill the screen', async () => {
  const app = fakes();
  longHistory(app, 400);
  await render(app);
  await click('Release notes');
  sized(200, 300);
  await click('Earlier messages');
  // The asked page and three more.
  expect(reads(app)).toBe(5);
});

test('focus on the button for older messages moves to the first one when it leaves', async () => {
  const app = fakes();
  longHistory(app, 80);
  await render(app);
  await click('Release notes');
  named('Earlier messages')!.focus();
  await click('Earlier messages');
  expect(named('Earlier messages')).toBeUndefined();
  expect(document.activeElement?.textContent).toContain('Entry 1.');
});

test('a retry keeps the focus, and pages added above are not read out', async () => {
  const app = fakes();
  longHistory(app, 80);
  await render(app);
  await click('Release notes');
  const log = () => document.querySelector('[role=log]')!;
  app.fail.add('view');
  named('Earlier messages')!.focus();
  await click('Earlier messages');
  expect(document.activeElement).toBe(named('Try again')!);
  app.fail.delete('view');
  const view = app.ports.api.view.bind(app.ports.api);
  let release = () => {};
  app.ports.api.view = (id, options) =>
    new Promise((resolve, reject) => {
      release = () => void view(id, options).then(resolve, reject);
    });
  const announced: (string | null)[] = [];
  const watch = new MutationObserver(() => announced.push(log().getAttribute('aria-live')));
  watch.observe(log(), { attributeFilter: ['aria-live'] });
  await click('Try again');
  // A reply that arrives during the read is still announced.
  expect(log().getAttribute('aria-live')).toBeNull();
  await push(release);
  expect(log().getAttribute('aria-live')).toBeNull();
  watch.disconnect();
  expect(announced.length).toBeGreaterThan(0);
  expect(document.activeElement?.textContent).toContain('Entry 1.');
});

test('a search hit loads the entries around it, with newer ones on request and the latest in one step', async () => {
  const app = fakes();
  const id = longHistory(app, 200);
  await render(app);
  const { conversationPath } = await import('../../apps/web/platform/paths');
  await push(() =>
    app.env.route.view(conversationPath(id), 'push', { from: 'search', sequence: 70 }),
  );
  expect(page()).toContain('Entry 70.');
  expect(page()).not.toContain('Entry 200.');
  app.fail.add('view');
  await click('Newer messages');
  expect(page()).toContain('Couldn’t load newer messages.');
  app.fail.delete('view');
  await click('Try again');
  expect(page()).toContain('Entry 120.');
  await click('Latest messages');
  expect(page()).toContain('Entry 200.');
  expect(page()).not.toContain('Entry 70.');
});

test('a version change reads the newest entries again and keeps the older ones, and a gap replaces them', async () => {
  const app = fakes();
  const id = longHistory(app, 120);
  await render(app);
  await click('Release notes');
  await push(() => app.events().snapshot(snapshot(2)));
  await click('Earlier messages');
  expect(page()).toContain('Entry 21.');
  app.histories[id]!.push({ ...entry(2, 121, 'user', 'Entry 121.'), origin: 'typed' });
  await push(() => app.events().snapshot({ ...snapshot(2), historyVersion: 9 }));
  expect(page()).toContain('Entry 121.');
  expect(page()).toContain('Entry 21.');
  // More than a window arrived while the stream was away: the older entries would hide a gap.
  for (let n = 122; n <= 400; n++)
    app.histories[id]!.push({ ...entry(2, n, 'user', `Entry ${n}.`), origin: 'typed' });
  await push(() => app.events().snapshot({ ...snapshot(2), historyVersion: 10 }));
  expect(page()).toContain('Entry 400.');
  expect(page()).not.toContain('Entry 21.');
  expect(named('Earlier messages')).toBeDefined();
});

const labelledSwitch = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role=switch]')].find(
    (item) => document.querySelector(`label[for="${item.id}"]`)?.textContent === label,
  ) ?? null;
const missedSwitch = () => labelledSwitch('Read missed notices');
const workingSwitch = () => labelledSwitch('Working sound');

test('the call panel switches the working sound as the saved sound setting', async () => {
  const app = fakes();
  withMissedNotices(app);
  const saves: unknown[] = [];
  const save = app.ports.api.saveEarconSettings.bind(app.ports.api);
  app.ports.api.saveEarconSettings = (value) => {
    saves.push(value);
    return save(value);
  };
  await render(app);
  await click('Model and reasoning');
  expect(workingSwitch()!.getAttribute('aria-checked')).toBe('true');
  await push(() => workingSwitch()!.click());
  expect(saves.at(-1)).toEqual({ assets: { working: 'off' } });
  expect(workingSwitch()!.getAttribute('aria-checked')).toBe('false');
  expect((await app.ports.api.earconSettings()).values.assets?.['working']).toBe('off');
  await push(() => workingSwitch()!.click());
  expect(saves.at(-1)).toEqual({});
  expect(workingSwitch()!.getAttribute('aria-checked')).toBe('true');
});

test('a failed save keeps the working sound switch on and shows the error', async () => {
  const app = fakes();
  withMissedNotices(app);
  app.ports.api.saveEarconSettings = () => Promise.reject(new Error('offline'));
  await render(app);
  await click('Model and reasoning');
  await push(() => workingSwitch()!.click());
  expect(workingSwitch()!.getAttribute('aria-checked')).toBe('true');
  expect(page()).toContain('Sounds could not be saved');
});

test('the switches under the call model show only what can be changed', async () => {
  for (const [mode, sounds] of [
    ['unlisted', true],
    ['listed', false],
    ['unlisted', false],
  ] as const) {
    const app = fakes();
    withMissedNotices(app, mode);
    if (!sounds) app.ports.api.earconSettings = () => Promise.reject(new Error('offline'));
    await render(app);
    await click('Model and reasoning');
    expect(workingSwitch() !== null).toBe(sounds);
    expect(missedSwitch() !== null).toBe(mode === 'listed');
    expect(document.querySelector('[aria-label="Voice options"]') !== null).toBe(
      sounds || mode === 'listed',
    );
    await push(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  }
});

test('the working sound switch is off and inactive while call sounds are off', async () => {
  const app = fakes();
  withMissedNotices(app);
  await app.ports.api.saveEarconSettings({ enabled: false });
  await render(app);
  await click('Model and reasoning');
  expect(workingSwitch()!.getAttribute('aria-checked')).toBe('false');
  expect(workingSwitch()!.hasAttribute('disabled')).toBe(true);
});

/** Adds the between-call switch to the selected adapter, or points the selection at a missing one. */
function withMissedNotices(
  app: Fakes,
  mode: 'listed' | 'unlisted' | 'selected-missing' = 'listed',
) {
  const fixture = reasoningFixture(app);
  const read = app.ports.api.liveSettings.bind(app.ports.api);
  const save = app.ports.api.saveLiveSettings.bind(app.ports.api);
  const decorate = (value: LiveSettings): LiveSettings => {
    if (mode === 'selected-missing') return { ...value, selected: 'not-listed' };
    if (mode === 'unlisted') return value;
    return {
      ...value,
      adapters: value.adapters.map((item) =>
        item.descriptor.id === value.selected
          ? {
              ...item,
              descriptor: {
                ...item.descriptor,
                settings: [
                  ...item.descriptor.settings,
                  {
                    key: 'betweenCallMessagesSpoken',
                    label: 'Read messages received between calls',
                    kind: 'boolean' as const,
                    writable: 'browser' as const,
                    default: true,
                  },
                ],
              },
              defaults: { ...item.defaults, betweenCallMessagesSpoken: true },
              values: { betweenCallMessagesSpoken: true, ...item.values },
            }
          : item,
      ),
    };
  };
  app.ports.api.liveSettings = async (catalog) => decorate(await read(catalog));
  app.ports.api.saveLiveSettings = async (input) => decorate(await save(input));
  return fixture;
}

test('the call panel offers the missed notices switch, saves a change and drops the override when it matches the default', async () => {
  const app = fakes();
  const { saves } = withMissedNotices(app);
  await render(app);
  await click('Model and reasoning');
  expect(missedSwitch()!.getAttribute('aria-checked')).toBe('true');
  expect(page()).toContain('Read missed notices');
  await push(() => missedSwitch()!.click());
  expect(saves.at(-1)!.adapters!['gpt-live']!.values).toEqual({ betweenCallMessagesSpoken: false });
  await push(() => missedSwitch()!.click());
  expect(saves.at(-1)!.adapters!['gpt-live']!.values).toEqual({});
});

test('the missed notices switch is hidden when the adapter lacks it or the selected adapter is not listed', async () => {
  for (const mode of ['unlisted', 'selected-missing'] as const) {
    const app = fakes();
    withMissedNotices(app, mode);
    await render(app);
    if (mode === 'unlisted') await click('Model and reasoning');
    expect(missedSwitch()).toBeNull();
    expect(page()).not.toContain('Read missed notices');
    await push(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  }
});

test('a failed save keeps the missed notices switch on and shows the error', async () => {
  const app = fakes();
  withMissedNotices(app);
  await render(app);
  await click('Model and reasoning');
  app.ports.api.saveLiveSettings = () => Promise.reject(new Error('offline'));
  await push(() => missedSwitch()!.click());
  expect(missedSwitch()!.getAttribute('aria-checked')).toBe('true');
  expect(page()).toContain('Settings could not be saved');
});
