import { expect, spyOn, test } from 'bun:test';
import { BrowserSessions, Tokens } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import { configuration } from '../../packages/server/src/bootstrap/configuration';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { bindVoicePorts } from '../../packages/server/src/bootstrap/conversation-runtime';
import { agentAdmission } from '../../packages/server/src/bootstrap/agent-admission';
import { messageRouting } from '../../packages/server/src/bootstrap/message-routing';
import { agentJobs } from '../../packages/server/src/bootstrap/agent-jobs';
import { workspaceMcpConnections } from '../../packages/server/src/bootstrap/mcp-connections';
import { eventRetention } from '../../packages/server/src/bootstrap/retention';
import {
  attachmentFiles,
  createOwnedRuntime,
} from '../../packages/server/src/bootstrap/runtime/owned-runtime';
import { serverApi } from '../../packages/server/src/bootstrap/runtime/server-api';
import { canvasPreview } from '../../packages/server/src/platform/canvas-preview';
import { digest, identity } from '../../packages/server/src/platform/runtime';
import { scheduler } from '../../packages/server/src/platform/provider';
import { harness } from './helpers';

function loadedFixture() {
  return configuration(
    { cwd: process.cwd(), home: '/bootstrap-assembly-fixture' },
    { config_version: 1, profile: { live: { adapter: 'fake' } } },
  );
}

test('failed MCP assembly closes the prepared voice and preserves the original error', () => {
  const loaded = loadedFixture();
  const { store } = harness();
  const session = store.create(loaded.cwd);
  const registry = liveRegistry();
  const admission = agentAdmission(store, loaded.config.values.profile);
  const live = new FakeLive();
  const close = spyOn(live, 'close');
  const failure = new Error('MCP assembly fixture failure');
  const unexpected = () => {
    throw new Error('Unexpected runtime lookup');
  };
  const routing = messageRouting({
    store,
    folder: loaded.cwd,
    current: () => session.id,
    load: unexpected,
    use: unexpected,
    readVoiceStatus: () => undefined,
  });
  Object.defineProperty(routing, 'status', {
    // Agent setup copies routing fields; inject failure at the later MCP port read.
    enumerable: false,
    get() {
      throw failure;
    },
  });
  const jobs = agentJobs({
    store,
    folder: loaded.cwd,
    profile: loaded.config.values.profile,
    current: () => session.id,
    use: unexpected,
  });
  try {
    expect(() =>
      createOwnedRuntime(
        loaded,
        bindVoicePorts({ live: () => live }, registry, admission, loaded),
        store,
        session.id,
        {
          attachments: attachmentFiles(loaded),
          routing,
          jobs,
          artifacts: {} as never,
          files: {} as never,
        },
      ),
    ).toThrow(failure);
    expect(close).toHaveBeenCalledTimes(1);
    expect(store.session(session.id).folder).toBe(loaded.cwd);
  } finally {
    close.mockRestore();
    admission.close();
    registry.close();
    store.close();
  }
});

test('server settings audit the initial conversation without a voice runtime and yield through the default scheduler', async () => {
  const loaded = loadedFixture();
  const { store, db } = harness();
  const session = store.create(loaded.cwd);
  const registry = liveRegistry();
  const retention = eventRetention(store, scheduler);
  const state = {
    store,
    db,
    session,
    retention,
    tokens: new Tokens(db, digest, identity),
    browserSessions: new BrowserSessions(db, digest),
  };
  const audited: string[] = [];
  const unsubscribe = store.subscribe((event) => {
    if (event.type === 'config.changed') audited.push(event.sessionId);
  });
  const nextLanguage = loaded.config.values.profile.language === 'de' ? 'fr' : 'de';
  const replacement = {
    ...loaded,
    config: {
      ...loaded.config,
      values: {
        ...loaded.config.values,
        profile: { ...loaded.config.values.profile, language: nextLanguage },
      },
    },
  };
  let current = loaded;
  const holder = {
    current: () => current,
    active: () => undefined,
    prepare: () => () => {},
    reload() {
      current = replacement;
    },
  };
  const access = serverApi(
    { cwd: loaded.cwd, home: loaded.home },
    {
      preferredAgent: { name: null },
      mcpConnections: workspaceMcpConnections(loaded),
      hasProgram: () => false,
      canvas: canvasPreview(loaded.home),
    },
    { loaded, state, registry, browserAuth: undefined, origins: new Set() },
    holder,
  );
  access.listening('http://127.0.0.1:12345');
  const after = spyOn(scheduler, 'after');
  try {
    expect(access.apiOptions()).toBe(access.initialApi);
    expect(access.initialApi.conversations).toBeUndefined();
    access.initialApi.capabilities!.apply();
    expect(audited).toEqual([session.id]);
    expect(holder.current().config.values.profile.language).toBe(nextLanguage);
    expect(access.apiOptions()).toBe(access.initialApi);
    await access.initialApi.searchYield!();
    expect(after).toHaveBeenCalledTimes(1);
    expect(after.mock.calls[0]?.[0]).toBe(0);
  } finally {
    after.mockRestore();
    access.close();
    unsubscribe();
    retention.close();
    registry.close();
    store.close();
  }
});
