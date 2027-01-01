import { expect, test } from 'bun:test';
import { ApiError, httpApi } from '../../apps/web/platform/api';

interface Call {
  path: string;
  method: string;
  body: unknown;
  signal: boolean;
}
function recorder(answer: (path: string) => Response = () => Response.json({})) {
  const calls: Call[] = [];
  const fetch = ((path: string, init: RequestInit = {}) => {
    calls.push({
      path,
      method: init.method ?? 'GET',
      body:
        typeof init.body === 'string'
          ? init.body
          : init.body instanceof URLSearchParams
            ? init.body.toString()
            : undefined,
      signal: init.signal !== undefined,
    });
    return Promise.resolve(answer(path));
  }) as unknown as typeof globalThis.fetch;
  return { calls, api: httpApi(fetch, () => 'key-1') };
}
const line = (call: Call) => `${call.method} ${call.path}`;

test('settings routes use their documented method and path', async () => {
  const { calls, api } = recorder();
  await api.capabilities();
  await api.clientAccess();
  await api.changeCapabilities({});
  await api.applyCapabilities();
  await api.selectAgent('agent');
  await api.checkAgent('agent');
  await api.codingAgentToken({} as never);
  await api.secrets();
  await api.callLimits();
  await api.saveCallLimits({});
  await api.canvasPreview();
  await api.saveCanvasPreview({ enabled: false });
  await api.updateSettings();
  await api.saveUpdateSettings({} as never);
  await api.updateNotice();
  await api.earconSettings();
  await api.saveEarconSettings({});
  await api.liveSettings();
  await api.liveSettings(false);
  await api.liveSettings(true, true);
  await api.liveVoices('gpt-live');
  await api.liveVoices('gpt-live', 'de-DE');
  await api.saveLiveSettings({}, false);
  await api.mcpSettings();
  await api.mcpSaveConnection({} as never);
  await api.mcpSetEnabled({} as never);
  await api.mcpSetSelected({} as never);
  await api.mcpCheckSaved({} as never);
  await api.mcpSignIn('server');
  await api.mcpSignOut('server');
  await api.mcpReloadTools('server');
  expect(calls.map(line)).toEqual([
    'GET /v1/settings/capabilities',
    'GET /v1/settings/client-access',
    'PUT /v1/settings/capabilities',
    'POST /v1/settings/capabilities/apply',
    'PUT /v1/settings/agent-target',
    'POST /v1/settings/agent-check',
    'POST /v1/settings/coding-agents',
    'GET /v1/settings/secrets',
    'GET /v1/settings/call-limits',
    'PUT /v1/settings/call-limits',
    'GET /v1/settings/canvas',
    'PUT /v1/settings/canvas',
    'GET /v1/settings/updates',
    'PUT /v1/settings/updates',
    'GET /v1/settings/updates/notice',
    'GET /v1/settings/earcons',
    'PUT /v1/settings/earcons',
    'GET /v1/settings/live',
    'GET /v1/settings/live?catalog=false',
    'GET /v1/settings/live?refresh=true',
    'GET /v1/settings/voices?adapter=gpt-live',
    'GET /v1/settings/voices?adapter=gpt-live&language=de-DE',
    'PUT /v1/settings/live?catalog=false',
    'GET /v1/settings/mcp',
    'PUT /v1/settings/mcp/connection',
    'PUT /v1/settings/mcp/enabled',
    'PUT /v1/settings/mcp/selection',
    'POST /v1/settings/mcp/check-saved',
    'POST /v1/settings/mcp/sign-in',
    'POST /v1/settings/mcp/sign-out',
    'POST /v1/settings/mcp/reload-tools',
  ]);
});

test('secrets are posted as a form and a failed save reports its status', async () => {
  const { calls, api } = recorder();
  await api.saveSecret('ref', 'value', 'target', true);
  await api.saveSecret('ref', 'value', 'target', false);
  await api.checkSecret('ref', 'target');
  await api.removeSecret('ref');
  expect(calls.map(line)).toEqual([
    'POST /settings/secrets',
    'POST /settings/secrets',
    'POST /v1/settings/secrets/check',
    'DELETE /v1/settings/secrets',
  ]);
  expect(calls[0]?.body).toContain('separate=true');
  expect(calls[1]?.body).not.toContain('separate');
  const failing = recorder(() => Response.json({}, { status: 403 }));
  expect(await failing.api.saveSecret('r', 'v', 't', false).catch((e: unknown) => e)).toMatchObject(
    { status: 403 },
  );
});

test('call and conversation routes encode ids, filters and cancellation signals', async () => {
  const { calls, api } = recorder();
  const signal = new AbortController().signal;
  await api.callStatus();
  await api.callStatus(signal);
  await api.endDisplayedCall('a/b');
  await api.conversations(2, 3, true);
  await api.conversations();
  await api.searchConversations('words');
  await api.searchConversations('words', 'next', signal);
  await api.conversationUsage('a/b');
  await api.conversationUsage('a/b', signal);
  await api.remoteTasks('a/b', signal);
  await api.endRemoteTask('a/b', 'call/1');
  await api.organizeConversation('c1', {});
  await api.conversationTextModel('c1');
  await api.saveConversationTextModel('c1', 'model');
  await api.saveConversationTextEffort('c1', 'low');
  await api.conversationFolders();
  await api.conversationFolders(4);
  await api.createConversationFolder('n');
  await api.renameConversationFolder(1, 'n');
  await api.deleteConversationFolder(1);
  await api.moveConversation('c1', null);
  expect(calls.map(line)).toEqual([
    'GET /v1/call',
    'GET /v1/call',
    'POST /v1/call/a%2Fb/end',
    'GET /v1/conversations?cursor=2&folderId=3&archived=true',
    'GET /v1/conversations',
    'GET /v1/conversations/search?q=words',
    'GET /v1/conversations/search?q=words&cursor=next',
    'GET /v1/conversations/a%2Fb/usage',
    'GET /v1/conversations/a%2Fb/usage',
    'GET /v1/conversations/a%2Fb/remote-tasks',
    'POST /v1/conversations/a%2Fb/remote-tasks/call%2F1/cancel',
    'PATCH /v1/conversations/c1/organization',
    'GET /v1/conversations/c1/text-model',
    'PUT /v1/conversations/c1/text-model',
    'PUT /v1/conversations/c1/text-model',
    'GET /v1/conversations/folders',
    'GET /v1/conversations/folders?cursor=4',
    'POST /v1/conversations/folders',
    'PATCH /v1/conversations/folders/1',
    'DELETE /v1/conversations/folders/1',
    'PUT /v1/conversations/c1/folder',
  ]);
  expect(calls.filter((call) => call.signal)).toHaveLength(4);
});

test('an attachment download returns the blob and a failure carries the server reason', async () => {
  const ok = recorder(() => new Response('bytes'));
  expect(await (await ok.api.downloadAttachment('c/1', 'att_1' as never)).text()).toBe('bytes');
  expect(line(ok.calls[0]!)).toBe('GET /v1/conversations/c%2F1/attachments/att_1');
  const bad = recorder(() => Response.json({ error: 'gone' }, { status: 404 }));
  const error = await bad.api.downloadAttachment('c', 'a' as never).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 404, reason: 'gone' });
});
