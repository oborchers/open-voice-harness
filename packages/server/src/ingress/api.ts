import { browserDiagnostics } from './browser-diagnostics';
import { auditRejection } from './request-audit';
import { runtimeErrorClass, type SessionId } from '@ovh/core/contracts';
import { OperatorInbox, parseConnection } from '@ovh/core';
import { readJson } from './request-json';
import { conversationInputApi } from './conversation-input-api';
import { remoteTaskApi } from './remote-task-api';
import { conversationApi } from './conversation-api';
import { acceptAgentEvent, jobsRoute } from './agent-job-routes';
import { messagesRoute } from './message-routes';
import { inboxApi } from './inbox-api';
import { artifactApi } from './artifact-api';
import { canvasApi, canvasDesk } from './canvas-api';
import { decisionApi, decisionDesk } from './decision-api';
import { documentApi } from './document-api';
import { fileApi, transferApi } from './file-api';
import { localOperatorRequest } from './security';
import { oauthRoute, operationFor, type Operation } from './access';
import { principal, validIdentity, type RequestIdentity } from './credentials';
import { readEvents } from './events';
import { setupRequired, setupRoute } from './setup';
import { callAction, callControl, callEnd, voiceStatus } from './call-api';
import { sourceSettingsRoute } from './source-settings';
import { browserPreferencesRoute } from './browser-preferences';
import type { ApiOptions } from './api-auth';
import {
  boundaryRejection,
  authenticatedOperation,
  liveRejection,
  operatorRequest,
} from './api-auth';
import { apiError, ServiceUnavailable, revoked } from './api-errors';
import {
  approvalSettingsRoute,
  capabilitySettingsRoute,
  liveSettingsRoute,
  answerRequest,
} from './settings-api';

export type { ApiOptions } from './api-auth';
export { authorizeAudio } from './api-auth';
const json = (value: unknown, status = 200) => Response.json(value, { status });
export function api(options: ApiOptions): (request: Request, peer?: string) => Promise<Response> {
  const state = apiState(options);
  const inputs = options.conversationInputs
    ? conversationInputApi(options.store, state.folder, options.conversationInputs)
    : undefined;
  const remote = remoteTaskApi(options.store, state.folder, options.remoteTasks);
  const conversations = async (request: Request, identity: RequestIdentity) =>
    (await remote(request)) ??
    (await inputs?.(request, {
      principal: identity.sender,
      valid: () => validIdentity(identity),
    })) ??
    state.conversations(request, {
      principal: identity.sender,
      valid: () => validIdentity(identity),
    });
  const views = viewApi(options, state.folder);
  async function route(request: Request, identity: RequestIdentity): Promise<Response> {
    const conversation = await conversations(request, identity);
    if (conversation) return conversation;
    const session = state.current();
    const folder = state.folder;
    const url = new URL(request.url);
    const key = request.headers.get('idempotency-key') ?? '';
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /v1/openapi.json':
        return json(options.openapi);
      case 'GET /v1/config/effective':
        if (!options.publicConfig)
          throw new ServiceUnavailable('Effective configuration unavailable');
        return json(options.publicConfig());
      case 'GET /v1/session':
        return json(options.store.snapshot(state.read(identity), true));
      case 'GET /v1/voice/status':
        return voiceStatus(url, options.messages, identity);
      case 'POST /v1/session/connections': {
        const input = parseConnection(await readJson(request));
        if (!validIdentity(identity)) return revoked();
        return json(
          options.store.mutate(
            `${principal(identity)}:${url.pathname}:${folder}`,
            key,
            JSON.stringify(input),
            () => options.store.connect(session, input.kind),
          ),
        );
      }
      case 'POST /v1/agents/events':
        return acceptAgentEvent(request, options, identity, folder);
      case 'POST /v1/requests/answer':
        return answerRequest(request, options, identity);
      case 'GET /v1/events':
        return readEvents(request, url, options, identity, state.current);
      default:
        return (await options.assets?.(request)) ?? json({ error: 'Route not found' }, 404);
    }
  }
  const handle = apiHandler(options, async (request, identity) =>
    request.method === 'POST' && new URL(request.url).pathname === '/v1/browser-diagnostics'
      ? browserDiagnostics(request, options.store, state.folder, identity)
      : ((await views(request, identity, () => validIdentity(identity))) ??
        route(request, identity)),
  );
  return async (request, peer) => {
    const response = await handle(request, peer);
    try {
      await auditRejection(request, response, options);
    } catch (error) {
      options.store.runtimeFailure(options.sessionId, {
        category: 'internal',
        location: 'api.audit',
        errorClass: runtimeErrorClass(error),
      });
    }
    if (new URL(request.url).pathname === '/v1/setup')
      response.headers.set('Cache-Control', 'no-store');
    return response;
  };
}
/** Reads and changes the interface makes outside a conversation's own address. */
function viewApi(options: ApiOptions, folder: string) {
  const inbox = options.messages
    ? inboxApi(new OperatorInbox(options.store, folder, options.messages.ports.clock))
    : undefined;
  const artifacts = artifactApi(options.store, folder, options.artifacts);
  const files = fileApi(options.files, (request) => operatorRequest(request, options));
  const decisions = decisionApi(
    decisionDesk(options.store, folder, options.eventScheduler),
    (request) => operatorRequest(request, options),
  );
  const canvas = canvasApi(canvasDesk(options.store, folder), options.files);
  const documents = documentApi(
    { documents: options.store.workspace.documents, folder },
    (request) => operatorRequest(request, options),
  );
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) =>
    (await inbox?.(request, valid)) ??
    (await files(request, identity, valid)) ??
    (await decisions(request, identity, valid)) ??
    (await canvas(request, identity, valid)) ??
    (await documents(request, identity, valid)) ??
    (await callAction(request, options.controlCall, identity)) ??
    artifacts(request, identity, valid);
}
function apiState(options: ApiOptions) {
  let session = options.sessionId;
  const folder = options.store.session(session).folder;
  const current = () => options.conversations?.current() ?? session;
  const control = options.conversations ?? {
    current,
    callRunning: () => false,
    select: (id: SessionId) => {
      session = id;
      options.store.conversations.select(folder, id);
    },
    remove: () => {},
  };

  return {
    current,
    folder,
    read: (identity: RequestIdentity) =>
      identity.kind === 'operator' && !options.conversations ? options.sessionId : current(),
    conversations: conversationApi({
      store: options.store,
      folder,
      control,
      liveReady: () => {
        if (!options.resolveLive) throw new ServiceUnavailable('Live setup required');
        options.resolveLive();
      },
      attachments: options.conversationInputs?.attachments,
      searchYield: options.searchYield,
    }),
  };
}

function apiHandler(
  options: ApiOptions,
  route: (request: Request, identity: RequestIdentity) => Promise<Response>,
) {
  return async (request: Request, peer?: string) => {
    try {
      const boundary = boundaryRejection(request, options);
      if (boundary) return boundary;
      const operation = operationFor(request)!;
      if (operation === 'transfer') return await transferApi(request, options.files);
      if (!request.headers.has('authorization') && (operation === 'login' || operation === 'oauth'))
        return await publicRoute(request, operation, options);
      const identity = authenticatedOperation(request, options, operation);
      if (identity instanceof Response) return identity;
      if (operation === 'mcp-settings' && options.mcpSettings) {
        const response = await options.mcpSettings(request, identity, peer);
        return validIdentity(identity) ? response : revoked();
      }
      if (operation === 'call-end') return callEnd(request, options, identity, peer);
      if (operation === 'call-control') return callControl(request, options, identity, peer);
      if (operation === 'setup-read' || operation === 'setup-write')
        return await authorizedSetup(request, options, identity, operation, peer);
      return await protectedRoute(request, options, identity, operation, { route, peer });
    } catch (error) {
      return apiError(error, options, request);
    }
  };
}

async function authorizedSetup(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  operation: Operation,
  peer: string | undefined,
) {
  if (!options.setup) return json({ error: 'Route not found' }, 404);
  const local = localOperatorRequest(request, options.config.values.server, peer, identity.kind);
  if (operation === 'setup-write' && !local) return json({ error: 'Local operator required' }, 403);
  const response = await setupRoute(request, options.setup, local);
  return validIdentity(identity) ? response : revoked();
}

async function publicRoute(request: Request, operation: Operation, options: ApiOptions) {
  return (
    (await (oauthRoute(request, operation)
      ? options.remoteOAuth?.route(request)
      : options.browserAuth?.route(request))) ?? json({ error: 'Route not found' }, 404)
  );
}

async function protectedRoute(
  request: Request,
  options: ApiOptions,
  identity: RequestIdentity,
  operation: Operation,
  handlers: { route: Parameters<typeof apiHandler>[1]; peer: string | undefined },
) {
  if (['login', 'oauth', 'account', 'consent'].includes(operation))
    return await publicRoute(request, operation, options);
  const rejected = await runtimeRejection(request, options, operation);
  if (rejected) return rejected;
  const response =
    (await (operation === 'secrets'
      ? options.settings?.(request, handlers.peer, () => validIdentity(identity))
      : undefined)) ??
    (await sourceSettingsRoute(
      request,
      options,
      () => operatorRequest(request, options),
      () => validIdentity(identity),
    )) ??
    (await browserPreferencesRoute(request, options, {
      confirm: () => operatorRequest(request, options),
      revoked: () => (validIdentity(identity) ? undefined : revoked()),
    })) ??
    (await liveSettingsRoute(request, options, identity)) ??
    (await approvalSettingsRoute(request, options, identity)) ??
    (await capabilitySettingsRoute(request, options, identity, handlers.peer)) ??
    (await jobsRoute(request, options, identity)) ??
    (await messagesRoute(request, options, identity)) ??
    (await handlers.route(request, identity));
  if (validIdentity(identity)) return response;
  void response.body?.cancel().catch(() => {});
  return revoked();
}

async function runtimeRejection(request: Request, options: ApiOptions, operation: Operation) {
  const path = new URL(request.url).pathname;
  if (
    options.setupOnly &&
    operation !== 'assets' &&
    operation !== 'secrets' &&
    path !== '/v1/openapi.json'
  )
    return setupRequired();
  if (
    operation === 'local-operator' ||
    operation === 'mcp' ||
    path === '/v1/audio' ||
    (request.method === 'POST' &&
      /^\/v1\/conversations(?:\/[^/]+\/(?:resume|messages))?$/.test(path))
  )
    return liveRejection(options);
}
