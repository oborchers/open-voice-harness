import { afterEach, expect, test } from 'bun:test';
import { startTestRuntime } from '../fixtures/runtime';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

for (const [enabled, offered] of [
  [['status'], false],
  [['recall'], true],
  [['skill_load'], false],
] as const)
  test(`an explicit tool list with ${enabled[0]} ${offered ? 'offers' : 'leaves out'} recall`, () => {
    const options = workspace(`[profile.tools]\nenabled=${JSON.stringify(enabled)}`);
    const runtime = startTestRuntime(options);
    cleanup.push(() => runtime.close());
    const names = runtime.tools.definitions().map(({ name }) => name);
    expect(names.includes('recall')).toBe(offered);
  });
