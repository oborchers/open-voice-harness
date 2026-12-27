import { parseId } from '@ovh/core/contracts';
import type { RemoteTaskStatus } from '@ovh/core/contracts';
import { unregisterDom, registerDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { entry, fakes } from './web-fakes';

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
  sessionStorage.clear();
});

async function settle() {
  for (let i = 0; i < 3; i++) await act(() => Bun.sleep(1));
}
function button(name: string, within: ParentNode = document) {
  return [...within.querySelectorAll<HTMLElement>('button')].find(
    (node) => node.textContent.trim() === name,
  );
}
async function click(node: HTMLElement | undefined) {
  if (!node) throw new Error('Control not found');
  await act(async () => {
    node.click();
    await Promise.resolve();
  });
  await settle();
}
const panel = () => document.querySelector('aside[aria-label="Tasks"]')!;
const row = (text: string) =>
  [...panel().querySelectorAll('li')].find((item) => item.textContent.includes(text))!;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
const waiting = (index: number, tool: string, hours: number): RemoteTaskStatus => ({
  callId: parseId('call', `call_${String(index).padStart(26, '0')}`),
  server: 'relay',
  tool,
  state: 'working',
  startedAt: hoursAgo(hours),
  changedAt: hoursAgo(hours),
});

/** One task with a line in the history and two that the loaded history does not show. */
async function open() {
  const app = fakes();
  app.env.values.set('ovh.tasks', 'true');
  const tasks: RemoteTaskStatus[] = [
    waiting(1, 'measure_rooms', 3),
    { ...waiting(2, 'order_boxes', 2), lastAnsweredAt: hoursAgo(0) },
    { ...waiting(3, 'book_van', 0), state: 'input_required' },
  ];
  const line = entry(1, 1, 'agent', '');
  app.histories[line.conversationId] = [
    {
      ...line,
      toolEvent: {
        kind: 'tool_result',
        callId: tasks[0]!.callId,
        source: 'relay',
        tool: 'measure_rooms',
        state: 'waiting_reply',
      },
    },
  ];
  app.ports.api.remoteTasks = () => Promise.resolve({ tasks: [...tasks] });
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    await Promise.resolve();
  });
  await settle();
  await click(
    [...document.querySelectorAll<HTMLElement>('button, a')].find(
      (node) => node.textContent.trim() === 'Import test',
    ),
  );
  return { app, tasks };
}

test('open tasks of another system are listed, also those outside the loaded history', async () => {
  await open();
  expect(row('measure_rooms').textContent).toContain('Running since');
  expect(row('measure_rooms').textContent).toContain('no answer yet');
  expect(row('order boxes').textContent).toContain('last answer');
  expect(row('book van').textContent).toContain('Needs input');
  expect(row('book van').textContent).not.toContain('Running since');
});

test('ending a task asks first and shows how it ended', async () => {
  const { app, tasks } = await open();
  app.ports.api.endRemoteTask = () => {
    tasks.shift();
    return Promise.resolve({ status: 'unknown' });
  };
  await click(button('End task', row('measure_rooms')));
  expect(document.body.textContent).toContain('OVH asks relay to cancel measure_rooms');
  await click(button('Keep task'));
  expect(tasks).toHaveLength(3);
  await click(button('End task', row('measure_rooms')));
  await click(button('End task', document.querySelector('[role=alertdialog]')!));
  expect(row('measure_rooms').textContent).toContain('Unknown');
  expect(button('End task', row('measure_rooms'))).toBeUndefined();
});

test('a task outside the loaded history still says how it ended', async () => {
  const { app, tasks } = await open();
  app.ports.api.endRemoteTask = () => {
    tasks.splice(1, 1);
    return Promise.resolve({ status: 'cancelled' });
  };
  await click(button('End task', row('order boxes')));
  await click(button('End task', document.querySelector('[role=alertdialog]')!));
  expect(row('order boxes').textContent).toContain('Cancelled');
  expect(button('End task', row('order boxes'))).toBeUndefined();
});

test('a request that fails says so and can be repeated', async () => {
  const { app } = await open();
  app.ports.api.endRemoteTask = () => Promise.reject(new Error('offline'));
  await click(button('End task', row('order boxes')));
  await click(button('End task', document.querySelector('[role=alertdialog]')!));
  expect(row('order boxes').textContent).toContain('Couldn’t end the task.');
  expect(button('End task', row('order boxes'))).toBeDefined();
});
