import { McpClient, type McpLogin } from '@ovh/tools';
import { mcpGrantLockTimeoutMessage, type McpSource } from '@ovh/core/contracts';
import type { McpSettingsControl } from '../ingress/mcp-settings';
import { removeMcpGrant, mcpRuntime } from '../platform/mcp-runtime';
import { McpGrantLockTimeout, mcpGrantProbeWaitMs } from '../platform/mcp-grant-lock';

type Flow = Extract<McpLogin, { status: 'needs auth' }>;
interface Pending {
  owner: string;
  close(this: void): void;
  unwatch?: () => void;
  state?: string;
  finish?: Flow['acceptRedirect'];
}

export function browserMcpLogin(
  current: () => { cwd: string; home: string },
  sourceFor: (name: string) => McpSource | undefined,
) {
  const pending = new Map<string, Pending>();
  const configured = (name: string) => {
    const source = sourceFor(name);
    if (source?.config.transport === 'http' && source.config.oauth) return source;
  };
  const begin: McpSettingsControl['begin'] = async (name, redirect, owner) => {
    const loaded = current();
    const source = configured(name);
    if (!source) return;
    pending.get(name)?.close();
    let locked = false;
    const runtime = mcpRuntime(loaded.cwd, `${loaded.home}/state`, (_source, text) => {
      if (text === mcpGrantLockTimeoutMessage) locked = true;
    });
    const client = new McpClient(source, runtime);
    const entry: Pending = {
      owner: owner.id,
      close() {
        client.close();
        entry.unwatch?.();
        if (pending.get(name) === entry) pending.delete(name);
      },
    };
    pending.set(name, entry);
    if (owner.watch) entry.unwatch = owner.watch(entry.close);
    if (pending.get(name) !== entry) {
      entry.close();
      return 'failed';
    }
    const login = await client.login(AbortSignal.timeout(15000), redirect, mcpGrantProbeWaitMs);
    if (login.status !== 'needs auth' || pending.get(name) !== entry) {
      entry.close();
      return locked ? 'locked' : 'failed';
    }
    entry.state = new URL(login.authorizationUrl).searchParams.get('state')!;
    entry.finish = login.acceptRedirect;
    void login.completion.then(entry.close);
    return { authorizationUrl: login.authorizationUrl };
  };
  const control: Pick<McpSettingsControl, 'begin' | 'finish' | 'signOut'> = {
    begin,
    async finish(state, callback, owner) {
      const entry = [...pending.values()].find((flow) => flow.state === state);
      if (!entry?.finish || entry.owner !== owner) return false;
      const finish = entry.finish;
      delete entry.finish;
      return finish(callback);
    },
    async signOut(name) {
      const loaded = current();
      if (!configured(name)) return false;
      pending.get(name)?.close();
      try {
        await removeMcpGrant(`${loaded.home}/state`, name);
        return true;
      } catch (error) {
        if (error instanceof McpGrantLockTimeout) return 'locked';
        throw error;
      }
    },
  };
  return {
    control,
    close(this: void) {
      for (const flow of pending.values()) flow.close();
    },
  };
}
