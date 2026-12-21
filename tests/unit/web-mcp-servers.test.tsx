import { registerDom, unregisterDom } from './web-dom';
import { afterAll, afterEach, expect, test } from 'bun:test';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';
import type { McpServerStatus } from '@ovh/core/contracts';
import { ApiError } from '../../apps/web/platform/api';
import { fakes } from './web-fakes';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp, ServerState } = await import('../../apps/web/ui/mount');
const { McpServers } = await import('../../apps/web/ui/settings/mcp-servers');
let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

const server: McpServerStatus = {
  name: 'linear',
  sourcePath: '~/.ovh/mcp.toml',
  transport: 'http',
  status: 'needs auth',
  selected: true,
  oauth: true,
  signedIn: false,
};

async function render(calling: boolean, signInFails: number) {
  const app = fakes();
  app.ports.api.mcpSettings = () =>
    Promise.resolve({
      configFiles: ['~/.ovh/mcp.toml'],
      profileFile: '~/.ovh/profiles/work/profile.toml',
      configError: false,
      canManage: false,
      servers: [{ ...server }],
    } as never);
  app.ports.api.mcpSignIn = () => Promise.reject(new ApiError(signInFails));
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, app.ports);
    unmount = () => root.unmount();
    root.render(
      <ServerState>
        <McpServers api={app.ports.api} env={app.ports.env} calling={calling} signIn="/sign-in" />
      </ServerState>,
    );
    await Promise.resolve();
  });
  await act(() => new Promise<void>((done) => setTimeout(done, 5)));
}
const signInButton = () =>
  document.querySelector<HTMLButtonElement>('[aria-label="Sign in to linear"]')!;

test('a call in progress warns before a sign-in that needs authorization', async () => {
  await render(true, 502);
  expect(document.body.textContent).toContain('Starting sign-in opens the provider');
  await render(false, 502);
  expect(document.body.textContent).not.toContain('Starting sign-in opens the provider');
});

test('a sign-in that loses the grant lock reports the lock instead of a generic failure', async () => {
  await render(false, 409);
  await act(async () => {
    signInButton().click();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(mcpGrantLockTimeoutMessage);
});
