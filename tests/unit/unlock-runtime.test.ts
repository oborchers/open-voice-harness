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

test('an explicit list keeps every offered reading tool in client delegation', () => {
  const layer = unlockLayer(
    {
      profile: { live: {} } as Parameters<typeof unlockLayer>[0]['profile'],
      layer: { config_version: 1 },
      offered: [
        { name: 'mcp_result', effect: 'read' },
        { name: 'mcp_call' },
        { name: 'web_search', effect: 'read' },
      ],
      connected: false,
      readingByDefault: true,
    },
    { tools: { read: false } },
  );
  const enabled = layer.profile?.tools?.enabled;
  expect(enabled).toContain('mcp_result');
  expect(enabled).toContain('web_search');
  expect(enabled).not.toContain('mcp_call');
  expect(enabled).not.toContain('read');
  expect(enabled).not.toContain('bash');
});
