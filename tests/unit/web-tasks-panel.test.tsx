import { registerDom, unregisterDom } from './web-dom';
import { afterAll, expect, test } from 'bun:test';
import { taskBoard } from '../../apps/web/state/tasks';
import { task } from './web-fakes';

registerDom();
const { act } = await import('react');
// The package of the web app holds the library; its types are installed at the root.
const library: string = '../../apps/web/node_modules/react-dom/client';
const { createRoot } = (await import(library)) as typeof import('react-dom/client');
const { TasksPanel } = await import('../../apps/web/ui/tasks-panel');
// The same module instance that the components of the web app load.
const tooltips: string = Bun.resolveSync('radix-ui', import.meta.dir + '/../../apps/web/ui');
const { Tooltip } = (await import(tooltips)) as {
  Tooltip: {
    Provider: (props: { children: import('react').ReactNode }) => import('react').ReactNode;
  };
};
afterAll(unregisterDom);

test('a task card lists the follow-ups with their text, time and state', async () => {
  const running = task('running');
  const time = '2026-01-01T09:30:00.000Z';
  running.data.followUps = [
    { time, outcome: 'accepted', text: 'Skip the tests' },
    { time, outcome: 'rejected', text: 'And the docs' },
  ];
  const node = document.body.appendChild(document.createElement('div'));
  const root = createRoot(node);
  await act(async () => {
    root.render(
      <Tooltip.Provider>
        <TasksPanel
          narrow={false}
          board={taskBoard({ [running.id]: running }, {})}
          every={() => () => {}}
          answer={undefined}
          close={() => {}}
          title="Release"
          loading={false}
          historyFailed={false}
          recorded={[]}
          remote={{
            tasks: [],
            readAt: 0,
            end: () => {},
            ending: undefined,
            failed: undefined,
            ended: new Map(),
          }}
          other={undefined}
          heading={null}
          visit={() => {}}
        />
      </Tooltip.Provider>,
    );
    await Promise.resolve();
  });
  const shown = node.textContent;
  for (const part of ['Follow-ups', 'Skip the tests', 'Sent', 'And the docs', 'Not accepted'])
    expect(shown).toContain(part);
  expect([...node.querySelectorAll('time')].map((entry) => entry.dateTime)).toEqual([time, time]);
  await act(() => Promise.resolve(root.unmount()));
  node.remove();
});
