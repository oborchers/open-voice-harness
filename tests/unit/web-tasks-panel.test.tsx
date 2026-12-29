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

async function panel(shown: ReturnType<typeof task>) {
  const node = document.body.appendChild(document.createElement('div'));
  const root = createRoot(node);
  await act(async () => {
    root.render(
      <Tooltip.Provider>
        <TasksPanel
          narrow={false}
          board={taskBoard({ [shown.id]: shown }, {})}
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
  const close = async () => {
    await act(() => Promise.resolve(root.unmount()));
    node.remove();
  };
  return { node, close };
}

test('a task card lists the follow-ups with their text, time and state', async () => {
  const running = task('running');
  const time = '2026-01-01T09:30:00.000Z';
  running.data.followUps = [
    { time, outcome: 'accepted', text: 'Skip the tests' },
    { time, outcome: 'rejected', text: 'And the docs' },
  ];
  const { node, close } = await panel(running);
  const shown = node.textContent;
  for (const part of ['Follow-ups', 'Skip the tests', 'Sent', 'And the docs', 'Not accepted'])
    expect(shown).toContain(part);
  expect([...node.querySelectorAll('time')].map((entry) => entry.dateTime)).toEqual([time, time]);
  await close();
});

test('a failed start of a subagent keeps its reason in the tool list', () => {
  const running = task('running');
  Object.assign(running.data.activity!, {
    toolCalls: [
      { toolCallId: 'a', title: 'Child', status: 'completed', isSubagent: true },
      {
        toolCallId: 'b',
        title: 'Other child',
        status: 'failed',
        isSubagent: true,
        failureReason: 'No model available',
      },
    ],
  });
  const [view] = taskBoard({ a: running }, {}).tasks;
  expect(view!.tools).toMatchObject([{ title: 'Other child', reason: 'No model available' }]);
});

test('a failed tool of an agent shows its reason under its name', async () => {
  const running = task('running');
  Object.assign(running.data.activity!, {
    toolCalls: [
      {
        toolCallId: 'start',
        title: 'mcp__example__startup',
        kind: 'other',
        status: 'failed',
        failureReason: 'The example MCP server is not logged in',
      },
    ],
  });
  const { node, close } = await panel(running);
  expect(node.textContent).toContain(
    'mcp__example__startupThe example MCP server is not logged in',
  );
  expect(node.textContent).toContain('Failed');
  await close();
});
