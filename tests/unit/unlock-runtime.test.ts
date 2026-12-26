import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { activeRuntime, RuntimeLost } from '../../packages/server/src/bootstrap/active-runtime';
import { unlockLayer } from '../../packages/server/src/bootstrap/unlock-layer';

const session = parseId('ses', 'ses_00000000000000000000000001');

test('a failed replacement and rollback are reported as lost', () => {
  let builds = 0;
  const holder = activeRuntime('first', {
    load: () => 'second',
    prepare: () => () => {
      if (builds++) throw new Error('unreadable');
      return {
        runtimes: { id: () => session, select() {}, busy: () => undefined },
        close() {},
      };
    },
  });
  holder.prepare('first')();
  expect(() => holder.reload()).toThrow(RuntimeLost);
});

test('switching one tool off keeps every other offered tool', () => {
  const layer = unlockLayer(
    {
      profile: { live: {} } as Parameters<typeof unlockLayer>[0]['profile'],
      layer: { config_version: 1 },
      offered: [{ name: 'status', effect: 'read' }, { name: 'desk__ask' }],
      connected: false,
    },
    { tools: { read: false } },
  );
  const enabled = layer.profile?.tools?.enabled;
  expect(enabled).toContain('status');
  expect(enabled).toContain('desk__ask');
  expect(enabled).toContain('bash');
  expect(enabled).not.toContain('read');
});
