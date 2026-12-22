import { expect, test } from 'bun:test';
import { ApiError, httpApi } from '../../apps/web/platform/api';
import { browserEnv } from '../../apps/web/platform/browser';
import { connectEvents } from '../../apps/web/platform/events';
import { signInPath } from '../../apps/web/platform/network';

interface Sent {
  path: string;
  method: string;
  key: string | undefined;
  body: unknown;
}
function server(answer: (path: string, method: string) => Response) {
  const sent: Sent[] = [];
  const fetch = ((path: string, init: RequestInit) => {
    sent.push({
      path,
      method: init.method ?? 'GET',
      key: (init.headers as Record<string, string> | undefined)?.['Idempotency-Key'],
      body: init.body,
    });
    return Promise.resolve(answer(path, init.method ?? 'GET'));
  }) as unknown as typeof globalThis.fetch;
  return { sent, api: httpApi(fetch, () => 'key-1') };
}

test('conversation routes follow every transcript page and key each mutation', async () => {
  const { sent, api } = server((path) => {
    if (path.endsWith('cursor=0')) return Response.json({ entries: [1], nextCursor: 7 });
    if (path.endsWith('cursor=7')) return Response.json({ entries: [2], conversation: 'c' });
    return Response.json({});
  });
  await api.conversations();
  await api.conversations(3);
  expect((await api.view('conv_1')).entries).toEqual([1, 2] as never);
  await api.create();
  await api.resume('conv_1');
  await api.remove('conv_1');
  await api.answer({ requestId: 'req_1', outcome: 'declined' } as never);
  expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
    'GET /v1/conversations',
    'GET /v1/conversations?cursor=3',
    'GET /v1/conversations/conv_1?limit=100&cursor=0',
    'GET /v1/conversations/conv_1?limit=100&cursor=7',
    'POST /v1/conversations',
    'POST /v1/conversations/conv_1/resume',
    'DELETE /v1/conversations/conv_1',
    'POST /v1/requests/answer',
  ]);
  expect(sent.map((call) => call.key)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    'key-1',
    'key-1',
    'key-1',
    'key-1',
  ]);
  expect(sent.at(-1)!.body).toBe('{"requestId":"req_1","outcome":"declined"}');
});

test('folder navigation pages independently and sends only organization metadata on writes', async () => {
  const { sent, api } = server(() => Response.json({}));
  await api.conversationFolders();
  await api.conversationFolders(7);
  await api.conversations(3, 5);
  await api.createConversationFolder('Website');
  await api.renameConversationFolder(5, 'Website planning');
  await api.moveConversation('conv_1', 5);
  await api.moveConversation('conv_1', null);
  await api.deleteConversationFolder(5);

  expect(sent).toEqual([
    { path: '/v1/conversations/folders', method: 'GET', key: undefined, body: undefined },
    { path: '/v1/conversations/folders?cursor=7', method: 'GET', key: undefined, body: undefined },
    {
      path: '/v1/conversations?cursor=3&folderId=5',
      method: 'GET',
      key: undefined,
      body: undefined,
    },
    { path: '/v1/conversations/folders', method: 'POST', key: 'key-1', body: '{"name":"Website"}' },
    {
      path: '/v1/conversations/folders/5',
      method: 'PATCH',
      key: 'key-1',
      body: '{"name":"Website planning"}',
    },
    {
      path: '/v1/conversations/conv_1/folder',
      method: 'PUT',
      key: 'key-1',
      body: '{"folderId":5}',
    },
    {
      path: '/v1/conversations/conv_1/folder',
      method: 'PUT',
      key: 'key-1',
      body: '{"folderId":null}',
    },
    { path: '/v1/conversations/folders/5', method: 'DELETE', key: 'key-1', body: undefined },
  ]);
});

test('conversation reads stop with their signal', async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  const answer = (_input: unknown, init?: RequestInit) => {
    signals.push(init?.signal);
    return Promise.resolve(Response.json({ conversation: { id: 'conv_1' } }));
  };
  const api = httpApi(answer as typeof fetch);
  const { signal } = new AbortController();
  await api.conversations(undefined, undefined, false, signal);
  await api.conversationFolders(undefined, signal);
  expect(await api.conversation('conv_1', signal)).toEqual({ id: 'conv_1' } as never);
  expect(signals).toEqual([signal, signal, signal]);
});

test('an export asks for attachment status on every page and rejects a failed later page', async () => {
  let broken = true;
  const { sent, api } = server((path) => {
    if (path.includes('cursor=0&')) return Response.json({ entries: [1], nextCursor: 199 });
    return broken
      ? new Response('Offline', { status: 503 })
      : Response.json({ entries: [2], conversation: 'chosen' });
  });
  const read = () => api.view('conv_1', { includeAttachmentStatus: true });
  expect(await read().catch((error: unknown) => error)).toMatchObject({ status: 503 });
  broken = false;
  expect(await read()).toEqual({ entries: [1, 2], conversation: 'chosen' } as never);
  expect(sent.map((call) => call.path)).toEqual(
    [0, 199, 0, 199].map(
      (cursor) =>
        `/v1/conversations/conv_1?limit=100&cursor=${cursor}&includeAttachmentStatus=true`,
    ),
  );
  expect(sent.every((call) => call.method === 'GET')).toBe(true);
});

test('the file download uses the exact address and retains a failed response status', async () => {
  let status = 200;
  const { sent, api } = server(
    () => new Response(status === 200 ? 'second proposal' : null, { status }),
  );
  const download = () => api.downloadAttachment('conv_1', 'upl_2' as never);
  expect(await (await download()).text()).toBe('second proposal');
  status = 404;
  expect(await download().catch((error: unknown) => error)).toMatchObject({ status: 404 });
  expect(sent.map(({ path }) => path)).toEqual([
    '/v1/conversations/conv_1/attachments/upl_2',
    '/v1/conversations/conv_1/attachments/upl_2',
  ]);
});

test('failures keep their status, busy deletion returns the tasks', async () => {
  let status = 409;
  let body: unknown = { tasks: ['t'] };
  const { api } = server(() => Response.json(body, { status }));
  expect(await api.remove('conv_1')).toEqual({ busy: ['t'] } as never);
  body = {};
  const conflict = await api.remove('conv_1').catch((error: unknown) => error);
  expect((conflict as ApiError).status).toBe(409);
  status = 500;
  expect(await api.create().catch((error: unknown) => String(error))).toContain('500');
  expect(await api.auth()).toBe('signed-out');
  status = 404;
  expect(await api.auth()).toBe('none');
  status = 200;
  expect(await api.auth()).toBe('signed-in');
});
test('uploads travel as base64 and a refusal keeps the server explanation', async () => {
  let status = 200;
  const { sent, api } = server(() =>
    status === 200
      ? Response.json({ id: 'upl_1' })
      : Response.json({ error: 'Too many attachments' }, { status }),
  );
  const big = new Blob([new Uint8Array(40000).fill(65)]);
  const file = { file: big, name: 'a.txt', mediaType: 'text/plain' };
  expect(await api.upload('conv_1', file, 'upload-key')).toBe('upl_1' as never);
  await api.send('conv_1', { text: 'hi' }, 'message-key');
  await api.message('conv_1', 'txt_1');
  await api.cancelMessage('conv_1', 'txt_1');
  expect(sent.map((call) => [call.path, call.key])).toEqual([
    ['/v1/conversations/conv_1/attachments', 'upload-key'],
    ['/v1/conversations/conv_1/messages', 'message-key'],
    ['/v1/conversations/conv_1/messages/txt_1', undefined],
    ['/v1/conversations/conv_1/messages/txt_1/cancel', 'key-1'],
  ]);
  const body = JSON.parse(sent[0]!.body as string) as { data: string };
  expect(Buffer.from(body.data, 'base64')).toEqual(Buffer.alloc(40000, 65));
  status = 400;
  const refused = await api.send('conv_1', { text: '' }, 'k').catch((error: unknown) => error);
  expect((refused as ApiError).message).toBe('Too many attachments');
});
test('file previews are released again and identifiers are unique', () => {
  const env = browserEnv({} as Window);
  const preview = env.preview(new Blob(['x']));
  expect(preview.url).toStartWith('blob:');
  preview.release();
  expect(env.uuid()).not.toBe(env.uuid());
});
test('timers and the clipboard of the page are reached through the environment', async () => {
  const cancelled: unknown[] = [];
  const copied: string[] = [];
  const view = {
    navigator: { clipboard: { writeText: (text: string) => Promise.resolve(copied.push(text)) } },
    setTimeout: (work: () => void) => (work(), 1),
    clearTimeout: (timer: unknown) => cancelled.push(timer),
    setInterval: (work: () => void) => (work(), 2),
    clearInterval: (timer: unknown) => cancelled.push(timer),
  };
  const env = browserEnv(view as unknown as Window);
  let ran = 0;
  env.later(() => ran++)();
  env.every(10, () => ran++)();
  await env.copy('address');
  expect([ran, cancelled, copied]).toEqual([2, [1, 2], ['address']]);
});

test('call status stays read-only and hangup addresses the displayed call', async () => {
  const { sent, api } = server((path) =>
    Response.json(path.endsWith('/end') ? { ended: false } : { call: null }),
  );
  expect(await api.callStatus(new AbortController().signal)).toEqual({ call: null });
  expect(await api.callStatus()).toEqual({ call: null });
  expect(await api.endDisplayedCall('shown-call')).toEqual({ ended: false });
  expect(sent.map((request) => request.path)).toEqual([
    '/v1/call',
    '/v1/call',
    '/v1/call/shown-call/end',
  ]);
});

test('page visibility watchers release all visibility and connection listeners', () => {
  const document = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const view = Object.assign(new EventTarget(), { document });
  const env = browserEnv(view as unknown as Window);
  const visible: boolean[] = [];
  const stop = env.watchPage(() => visible.push(env.pageVisible()));
  expect(env.pageVisible()).toBe(false);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  for (const event of ['pageshow', 'online', 'offline']) view.dispatchEvent(new Event(event));
  stop();
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  for (const event of ['pageshow', 'online', 'offline']) view.dispatchEvent(new Event(event));
  expect(visible).toEqual([true, true, true, true]);
});

test('setup sends JSON and preserves the safe error code for user guidance', async () => {
  const sent: RequestInit[] = [];
  const fetch = ((_path: string, init: RequestInit) => {
    sent.push(init);
    if (init.method === 'GET') return Promise.resolve(Response.json({ status: 'setup_required' }));
    if (sent.length === 2) return Promise.resolve(Response.json({ status: 'ready', store: 'env' }));
    return Promise.resolve(Response.json({ code: 'environment_key_missing' }, { status: 422 }));
  }) as unknown as typeof globalThis.fetch;
  const api = httpApi(fetch);
  const input = { provider: 'gpt-live', useEnvironment: true, maxCostUsd: 2 } as const;
  expect(await api.setupStatus()).toEqual({ status: 'setup_required' });
  expect(await api.saveSetup(input)).toMatchObject({ store: 'env' });
  expect(sent[1]).toMatchObject({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const failure: unknown = await api.saveSetup(input).catch((error: unknown) => error);
  expect(failure).toMatchObject({ status: 422, code: 'environment_key_missing' });
});
test('the default client key and the event stream call fetch on the global object', async () => {
  const original = globalThis.fetch;
  const receivers: unknown[] = [];
  const keys: string[] = [];
  globalThis.fetch = function (this: unknown, _path: string, init?: RequestInit) {
    receivers.push(this);
    const key = (init?.headers as Record<string, string> | undefined)?.['Idempotency-Key'];
    if (key) keys.push(key);
    return Promise.resolve(Response.json({}, { status: 401 }));
  } as unknown as typeof globalThis.fetch;
  try {
    let signIn = 0;
    connectEvents({
      snapshot() {},
      event() {},
      reload() {},
      signIn: () => signIn++,
    })();
    await httpApi()
      .create()
      .catch(() => {});
    await Bun.sleep(0);
    expect(receivers.every((receiver) => receiver === globalThis)).toBe(true);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
  } finally {
    globalThis.fetch = original;
  }
});
test('browser facts survive refused storage and report media and page changes', () => {
  const stored = new Map<string, string>();
  let refuse = false;
  const listeners = new Map<string, (event: { persisted: boolean }) => void>();
  const listen = (name: string, work: (event: { persisted: boolean }) => void) =>
    listeners.set(name, work);
  const unlisten = (name: string) => listeners.delete(name);
  const root = { dataset: {} as Record<string, string> };
  const timers: string[] = [];
  const env = browserEnv({
    setInterval: (_work: () => void, milliseconds: number) => timers.push(`set ${milliseconds}`),
    clearInterval: (timer: number) => timers.push(`clear ${timer}`),
    localStorage: {
      getItem: (key: string) => {
        if (refuse) throw new Error('blocked');
        return stored.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (refuse) throw new Error('blocked');
        stored.set(key, value);
      },
    },
    matchMedia: (query: string) => ({
      matches: query === 'yes',
      addEventListener: listen,
      removeEventListener: unlisten,
    }),
    document: { documentElement: root },
    addEventListener: listen,
    removeEventListener: unlisten,
  } as unknown as Window);
  env.store('a', '1');
  expect(env.stored('a')).toBe('1');
  expect(env.stored('b')).toBeUndefined();
  refuse = true;
  env.store('a', '2');
  expect(env.stored('a')).toBe('2');
  expect(stored.get('a')).toBe('1');
  expect(env.matches('yes')).toBe(true);
  const stop = env.watch('yes', () => {});
  let left = 0;
  const leave = env.onPageHide(() => {
    left++;
  });
  expect([...listeners.keys()]).toEqual(['change', 'pagehide']);
  listeners.get('pagehide')!({ persisted: true });
  listeners.get('pagehide')!({ persisted: false });
  expect(left).toBe(1);
  stop();
  leave();
  expect(listeners.size).toBe(0);
  env.every(45, () => {})();
  expect(timers).toEqual(['set 45', 'clear 1']);
  env.theme(true);
  expect(root.dataset['theme']).toBe('dark');
  env.theme(false);
  expect(root.dataset['theme']).toBe('light');
});
test('setup progress survives a new tab and can resume progress from an older client', () => {
  const makeStorage = () => {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    } as unknown as Storage;
  };
  const sessionStorage = makeStorage();
  const localStorage = makeStorage();
  const env = browserEnv({ sessionStorage, localStorage } as Window);
  const reopened = browserEnv({ localStorage, sessionStorage: makeStorage() } as Window);
  expect(env.readSetupProgress()).toBeUndefined();
  sessionStorage.setItem('ovh.setup-progress', 'call');
  expect(env.readSetupProgress()).toBe('call');
  env.writeSetupProgress('microphone');
  expect(reopened.readSetupProgress()).toBe('microphone');
  env.writeSetupProgress('call');
  expect(reopened.readSetupProgress()).toBe('call');
  env.writeSetupProgress('agents');
  expect(reopened.readSetupProgress()).toBe('agents');
  env.writeSetupProgress();
  expect(reopened.readSetupProgress()).toBeUndefined();
  sessionStorage.setItem('ovh.setup-progress', 'call');
  expect(env.readSetupProgress()).toBeUndefined();
  const unavailable = browserEnv({} as Window);
  expect(unavailable.readSetupProgress()).toBeUndefined();
  unavailable.writeSetupProgress('call');
});
test('only folder-wide changes pass from another session', async () => {
  const frame = (seq: number, sessionId: string, type: string) =>
    `data: ${JSON.stringify({ seq, sessionId, type })}\n\n`;
  const seen: string[] = [];
  const body =
    frame(1, 'other', 'record.changed') +
    frame(2, 'other', 'conversation.selected') +
    frame(3, 'other', 'config.changed');
  const stop = connectEvents(
    { snapshot() {}, reload() {}, event: (event) => seen.push(event.type) },
    {
      fetch: ((path: string) =>
        Promise.resolve(
          path === '/v1/session'
            ? Response.json({ session: { id: 'mine' }, watermark: 0 })
            : new Response(body),
        )) as typeof globalThis.fetch,
      after: () => () => {},
    },
  );
  await Bun.sleep(5);
  stop();
  expect(seen).toEqual(['conversation.selected', 'config.changed']);
});

test('settings API uses server routes and same-origin mutations', async () => {
  const { sent, api } = server(() => Response.json({ values: {}, mode: 'ask' }));
  await api.liveSettings();
  await api.effectiveConfig();
  await api.saveLiveSettings({
    adapters: { 'gpt-live': { configVersion: 1, values: { voice: 'juni' } } },
  });
  await api.setApprovalMode('ask');
  await api.ruleFiles();
  await api.instructions();
  await api.reloadInstructions();
  await api.skillSettings();
  await api.reloadSkills();
  await api.saveSkillSettings({ scope: 'project', skill_sources: ['pi'] });
  expect(sent.map((item) => [item.path, item.method])).toEqual([
    ['/v1/settings/live', 'GET'],
    ['/v1/settings/effective', 'GET'],
    ['/v1/settings/live', 'PUT'],
    ['/v1/settings/approvals', 'PUT'],
    ['/v1/settings/rule-files', 'GET'],
    ['/v1/settings/instructions', 'GET'],
    ['/v1/settings/instructions', 'POST'],
    ['/v1/settings/skills', 'GET'],
    ['/v1/settings/skills', 'POST'],
    ['/v1/settings/skills', 'PUT'],
  ]);
  expect(sent[2]?.body).toBe(
    JSON.stringify({ adapters: { 'gpt-live': { configVersion: 1, values: { voice: 'juni' } } } }),
  );
});

test('capability settings use their own server routes', async () => {
  const { sent, api } = server(() => Response.json({}));
  await api.capabilities();
  await api.changeCapabilities({ tools: { read: true } });
  await api.applyCapabilities();
  await api.codingAgentToken({ action: 'create', sender: 'codex' });
  expect(sent.map((item) => [item.path, item.method])).toEqual([
    ['/v1/settings/capabilities', 'GET'],
    ['/v1/settings/capabilities', 'PUT'],
    ['/v1/settings/capabilities/apply', 'POST'],
    ['/v1/settings/coding-agents', 'POST'],
  ]);
});

test('MCP settings send a saved revision for probes and a server name for existing actions', async () => {
  const { sent, api } = server(() => Response.json({}));
  const connection = { server: 'fixture', url: 'https://example.test/mcp', oauth: true };
  const enable = { server: 'fixture', enabled: false };
  const check = { server: 'fixture', revision: 'a'.repeat(64) };
  const selection = { ...check, selected: true };
  await api.mcpSettings();
  await api.mcpSaveConnection(connection);
  await api.mcpSetEnabled(enable);
  await api.mcpSetSelected(selection);
  await api.mcpCheckSaved(check);
  await api.mcpSignIn('linear');
  await api.mcpSignOut('linear');
  await api.mcpReloadTools('linear');
  expect(sent.map((item) => [item.path, item.method, item.body])).toEqual([
    ['/v1/settings/mcp', 'GET', undefined],
    ['/v1/settings/mcp/connection', 'PUT', JSON.stringify(connection)],
    ['/v1/settings/mcp/enabled', 'PUT', JSON.stringify(enable)],
    ['/v1/settings/mcp/selection', 'PUT', JSON.stringify(selection)],
    ['/v1/settings/mcp/check-saved', 'POST', JSON.stringify(check)],
    ['/v1/settings/mcp/sign-in', 'POST', JSON.stringify({ server: 'linear' })],
    ['/v1/settings/mcp/sign-out', 'POST', JSON.stringify({ server: 'linear' })],
    ['/v1/settings/mcp/reload-tools', 'POST', JSON.stringify({ server: 'linear' })],
  ]);
});

test('call limits use the working-folder settings endpoint and preserve zero', async () => {
  const { sent, api } = server(() => Response.json({}));
  await api.callLimits();
  await api.saveCallLimits({ safetyCloseAfterSeconds: 0 });
  expect(sent.map((item) => [item.path, item.method, item.body])).toEqual([
    ['/v1/settings/call-limits', 'GET', undefined],
    ['/v1/settings/call-limits', 'PUT', JSON.stringify({ safetyCloseAfterSeconds: 0 })],
  ]);
});

test('sound settings stay on the server settings route', async () => {
  const { sent, api } = server(() => Response.json({ values: {} }));
  await api.earconSettings();
  await api.saveEarconSettings({ enabled: false });
  expect(sent.map((item) => [item.path, item.method])).toEqual([
    ['/v1/settings/earcons', 'GET'],
    ['/v1/settings/earcons', 'PUT'],
  ]);
  expect(sent[1]?.body).toBe(JSON.stringify({ enabled: false }));
});

test('update settings send only the server preference', async () => {
  const { sent, api } = server(() => Response.json({}));
  await api.updateSettings();
  await api.saveUpdateSettings({ enabled: false });
  expect(sent.map((item) => [item.path, item.method, item.body])).toEqual([
    ['/v1/settings/updates', 'GET', undefined],
    ['/v1/settings/updates', 'PUT', JSON.stringify({ enabled: false })],
  ]);
});

test('a hidden sound preview preserves volume and releases playback on stop', async () => {
  let played = 0,
    paused = 0,
    ended = 0;
  const audio = {
    src: '',
    onended: null as (() => void) | null,
    currentTime: 7,
    volume: 0.23,
    play: () => {
      played++;
      return Promise.resolve();
    },
    pause: () => {
      paused++;
    },
  };
  const env = browserEnv({ document: { createElement: () => audio } } as unknown as Window);
  const preview = env.sound('/earcons/ready.wav', () => ended++);
  await preview.play();
  expect(audio.src).toBe('/earcons/ready.wav');
  expect(played).toBe(1);
  audio.onended?.();
  expect(ended).toBe(1);
  preview.stop();
  expect(paused).toBe(1);
  expect(audio.currentTime).toBe(0);
  expect(audio.onended).toBeNull();
  expect(audio.volume).toBe(0.23);
});

test('keys are listed as JSON and saved through the existing form route', async () => {
  const { sent, api } = server((path) =>
    path === '/settings/secrets' ? new Response('Set.') : Response.json({ keys: [] }),
  );
  expect(await api.secrets()).toEqual({ keys: [] });
  await api.saveSecret('live.key', 'a value', 'snapshot-target', false);
  expect(sent.map((item) => [item.path, item.method])).toEqual([
    ['/v1/settings/secrets', 'GET'],
    ['/settings/secrets', 'POST'],
  ]);
  const refused = server(() => new Response('Local operator required', { status: 403 }));
  const failure = await refused.api
    .saveSecret('live.key', 'x', 'snapshot-target', false)
    .catch((error: unknown) => error);
  expect(failure).toMatchObject({ status: 403 });
});

test('the route changes the address without a reload and goes back only within the app', () => {
  const states: unknown[] = [null];
  const paths = ['/'];
  const popped = new Set<() => void>();
  let went = 0;
  const view = {
    location: {
      search: '?signin=ok',
      assign: (url: string) => paths.push(url),
      get pathname() {
        return paths.at(-1)!;
      },
    },
    history: {
      get state() {
        return states.at(-1);
      },
      pushState(state: unknown, _title: string, path: string) {
        states.push(state);
        paths.push(path);
      },
      replaceState(state: unknown, _title: string, path: string) {
        states[states.length - 1] = state;
        paths[paths.length - 1] = path;
      },
      back: () => void went++,
      go: (delta: number) => void (went -= delta),
    },
    addEventListener: (_name: string, work: () => void) => popped.add(work),
    removeEventListener: (_name: string, work: () => void) => popped.delete(work),
  };
  const { route } = browserEnv(view as unknown as Window);
  let changes = 0;
  const unwatch = route.watch(() => changes++);
  route.back('/settings');
  expect([route.path(), went]).toEqual(['/settings', 0]);
  route.go('/settings/tools');
  route.replace('/settings/agents');
  expect(route.path()).toBe('/settings/agents');
  route.back('/');
  expect([went, changes]).toEqual([1, 3]);
  popped.forEach((work) => work());
  expect(changes).toBe(4);
  route.go('/settings/mcp');
  route.home();
  // The first visit was inside settings, so there is no start view to step back to.
  expect([route.path(), went]).toEqual(['/', 1]);
  expect(route.search()).toBe('?signin=ok');
  route.navigate('https://example.test/authorize');
  expect(route.path()).toBe('https://example.test/authorize');
  unwatch();
  expect(popped.size).toBe(0);
});

test('cost-warning settings use the local read path and replace thresholds with a keyed write', async () => {
  const { api, sent } = server(() =>
    Response.json({
      preferences: { timeZone: 'UTC' },
      preferencesAvailable: true,
      coverageSince: '2026-12-15T00:00:00.000Z',
      periods: [],
    }),
  );
  expect((await api.costWarnings(false)).periods).toEqual([]);
  expect((await api.costWarnings(true, new AbortController().signal)).preferences).toEqual({
    timeZone: 'UTC',
  });
  await api.saveCostWarnings({ timeZone: 'Europe/Berlin', dailyUsd: 1 });
  expect(sent.map(({ path, method, key }) => [method, path, key])).toEqual([
    ['GET', '/v1/settings/cost-warnings', undefined],
    ['GET', '/v1/settings/cost-warnings?includeDisabled=true', undefined],
    ['PUT', '/v1/settings/cost-warnings', 'key-1'],
  ]);
  expect(sent[2]?.body).toBe('{"timeZone":"Europe/Berlin","dailyUsd":1}');
});

test('inbox pages, details and cleanup address only the inbox routes', async () => {
  const { sent, api } = server((path) =>
    path.includes('/missing?') ? Response.json({}, { status: 404 }) : Response.json({}),
  );
  const signal = new AbortController().signal;
  await api.inbox.list('notice', 'unread', undefined, signal);
  await api.inbox.list('notice', 'read', 'old|next', signal);
  await api.inbox.detail('msg_1', 4000, signal);
  expect(await api.inbox.detail('missing', 0, signal)).toBeNull();
  await api.inbox.hide('msg_1');
  expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
    'GET /v1/inbox?kind=notice&readState=unread',
    'GET /v1/inbox?kind=notice&readState=read&cursor=old%7Cnext',
    'GET /v1/inbox/msg_1?offset=4000',
    'GET /v1/inbox/missing?offset=0',
    'PUT /v1/inbox/msg_1/hide',
  ]);
});

function historyWindow(start: string) {
  const entries: { path: string; state: unknown }[] = [{ path: start, state: null }];
  let index = 0;
  const popped = new Set<() => void>();
  const view = {
    location: {
      search: '',
      origin: 'https://ovh.example',
      assign: () => {},
      get pathname() {
        return entries[index]!.path;
      },
    },
    history: {
      get state() {
        return entries[index]!.state;
      },
      pushState(state: unknown, _title: string, path: string) {
        entries.length = index + 1;
        entries.push({ path, state });
        index++;
      },
      replaceState(state: unknown, _title: string, path: string) {
        entries[index] = { path, state };
      },
      back: () => view.history.go(-1),
      go(delta: number) {
        index += delta;
        popped.forEach((work) => work());
      },
    },
    addEventListener: (_name: string, work: () => void) => popped.add(work),
    removeEventListener: (_name: string, work: () => void) => popped.delete(work),
  };
  const { route } = browserEnv(view as unknown as Window);
  return { route, entries, view, index: () => index };
}

test('working views get an entry each and settings return to the view they were opened from', () => {
  const a = '/c/conv_00000000000000000000000001';
  const b = '/c/conv_00000000000000000000000002';
  const { route, entries, index } = historyWindow(a);
  const seen: string[] = [];
  route.watch(() => seen.push(route.path()));
  route.view(b, 'push', { from: 'search', sequence: 4 });
  expect(entries.map((entry) => entry.path)).toEqual([a, b]);
  expect(route.data()).toEqual({ from: 'search', sequence: 4 });
  route.view(b, 'push', { from: 'search', sequence: 4 });
  expect(entries).toHaveLength(2);
  route.view('/', 'replace');
  expect(entries.map((entry) => entry.path)).toEqual([a, '/']);
  route.view(b, 'replace');
  route.go('/settings');
  route.go('/settings/tools');
  route.home();
  // The settings entries are stepped over, back to the entry they started from.
  expect([route.path(), index()]).toEqual([b, 1]);
  route.go('/settings');
  // Opening another conversation in settings keeps the address and decides where home leads.
  route.view(a);
  expect(route.path()).toBe('/settings');
  route.home();
  expect([route.path(), seen.at(-1)]).toEqual([a, a]);
  expect(route.link(a)).toBe('https://ovh.example' + a);
});

test('settings opened by a direct visit lead home to the start view or the view named since', () => {
  const direct = historyWindow('/settings/tools');
  direct.route.home();
  expect(direct.route.path()).toBe('/');
  const named = historyWindow('/settings');
  named.route.view('/c/conv_00000000000000000000000003');
  expect(named.route.path()).toBe('/settings');
  named.route.home();
  expect(named.route.path()).toBe('/c/conv_00000000000000000000000003');
  expect(signInPath('/c/conv_00000000000000000000000003')).toBe(
    '/auth/login?returnTo=%2Fc%2Fconv_00000000000000000000000003',
  );
  for (const path of [
    '/c/short',
    '/c/conv_00000000000000000000000003/x',
    '/c/',
    'https://example.test/',
  ])
    expect(signInPath(path)).toBe('/auth/login');
});

test('a reload inside settings still leads back to the view they were opened from', () => {
  const a = '/c/conv_00000000000000000000000001';
  const window = historyWindow(a);
  window.route.view(a, 'replace', { from: 'search', sequence: 9 });
  window.route.go('/settings');
  window.route.go('/settings/tools');
  // A reload keeps the history entries but forgets everything the page remembered.
  const reloaded = browserEnv(window.view as unknown as Window).route;
  reloaded.watch(() => {});
  reloaded.home();
  expect([reloaded.path(), window.index()]).toEqual([a, 0]);
  expect(reloaded.data()).toEqual({ from: 'search', sequence: 9 });
});

test('another target in the same conversation is a view of its own', () => {
  const a = '/c/conv_00000000000000000000000001';
  const { route, entries } = historyWindow(a);
  route.view(a, 'push', { from: 'search', sequence: 4 });
  expect(entries).toHaveLength(2);
  route.view(a, 'push', { from: 'search', sequence: 4 });
  expect(entries).toHaveLength(2);
  route.view(a, 'push', { from: 'search', sequence: 8 });
  expect(entries).toHaveLength(3);
  route.view(a);
  expect(entries).toHaveLength(4);
  route.view(a);
  expect(entries).toHaveLength(4);
  expect(route.data()).toBeUndefined();
});

test('a transcript window asks for one position, with attachment status, and can be cancelled', async () => {
  const { sent, api } = server(() => Response.json({ entries: [], conversation: 'c' }));
  const controller = new AbortController();
  await api.window('conv_1', { latest: true }, controller.signal);
  await api.window('conv_1', { before: 51 });
  await api.window('conv_1', { around: 70 });
  await api.window('conv_1', { after: 99 });
  const status = '&includeAttachmentStatus=true';
  expect(sent.map((call) => call.path)).toEqual([
    `/v1/conversations/conv_1?limit=20&latest=true${status}`,
    `/v1/conversations/conv_1?limit=20&before=51${status}`,
    `/v1/conversations/conv_1?limit=20&around=70${status}`,
    `/v1/conversations/conv_1?limit=100&cursor=99${status}`,
  ]);
  const { api: failing } = server(() => new Response('Offline', { status: 503 }));
  expect(
    await failing.window('conv_1', { latest: true }).catch((error: unknown) => error),
  ).toMatchObject({
    status: 503,
  });
});

test('a cancelled window read rejects and the signal reaches the request', async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const api = httpApi(((_path: string, init?: RequestInit) => {
    signals.push(init?.signal ?? undefined);
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      );
    });
  }) as unknown as typeof fetch);
  const controller = new AbortController();
  const pending = api.window('conv_1', { latest: true }, controller.signal);
  controller.abort();
  expect(await pending.catch((error: unknown) => (error as Error).name)).toBe('AbortError');
  expect(signals).toEqual([controller.signal]);
});
