import type { Store, Tokens, Messages } from '@ovh/core';
import type {
  EffectiveConfig,
  BrowserEffectiveConfig,
  PublicConfig,
  SessionId,
  AgentEvent,
  RequestAnswer,
  ApprovalSettings,
  Scheduler,
} from '@ovh/core/contracts';
import type { BrowserAuth } from './browser-auth';
import type { ConversationInputControl } from './conversation-input-api';
import type { RemoteTaskControl } from './remote-task-api';
import type { ConversationControl } from './conversation-api';
import type { AgentJobs } from './mcp-jobs';
import type { AgentMailbox } from './mailbox-api';
import type { ClientArtifacts } from './artifact-client';
import type { ClientFiles } from './file-client';
import type { RemoteOAuth } from './credentials';
import type { ListenerAccess } from './access';
import type { SetupControl } from './setup';
import type { AgentModelControl, CapabilityControl } from './capabilities';
import type { ControlCall, DisplayedCallControl } from './call-api';
import type { SourceSettingsControl } from './source-settings';
import type { BrowserPreferences } from './browser-preferences';

import { checkWebBoundary, isLoopback } from './security';
import { allowed, listenerRejection, remoteOperation, type Operation } from './access';
import { credential, type RequestIdentity } from './credentials';
import { setupRequired } from './setup';

export interface ApiOptions extends BrowserPreferences {
  access?: ListenerAccess;
  setup?: SetupControl;
  capabilities?: CapabilityControl;
  agentModels?: AgentModelControl;
  mcpSettings?: (request: Request, identity: RequestIdentity, peer?: string) => Promise<Response>;
  setupOnly?: boolean;
  store: Store;
  conversations?: ConversationControl;
  searchYield?: () => Promise<void>;
  /** Times the ping of an idle event stream. */
  eventScheduler?: Scheduler;
  conversationInputs?: ConversationInputControl;
  remoteTasks?: RemoteTaskControl;
  endCall?: (owner?: string) => boolean;
  displayedCall?: DisplayedCallControl;
  controlCall?: ControlCall;
  tokens: Tokens;
  watchToken?: (valid: () => boolean, expired: () => void) => () => void;
  config: EffectiveConfig;
  publicConfig?: () => PublicConfig;
  browserEffectiveConfig?: () => BrowserEffectiveConfig;
  sourceSettings?: () => SourceSettingsControl;
  resolveLive?(): unknown;
  sessionId: SessionId;
  origins: Set<string>;
  openapi: object;
  messages?: Messages;
  jobs?: AgentJobs;
  mailbox?: AgentMailbox;
  artifacts?: ClientArtifacts;
  files?: ClientFiles;
  mcp?: (request: Request, identity: RequestIdentity) => Promise<Response>;
  remoteOAuth?: RemoteOAuth;
  agentEvents?: (event: AgentEvent, sender: string) => void;
  requestAnswer?: (answer: RequestAnswer) => Promise<RequestAnswer>;
  liveSettings?: {
    get(
      includeCatalog?: boolean,
      refresh?: boolean,
    ): Promise<import('@ovh/core/contracts').LiveSettings>;
    set(
      value: import('@ovh/core/contracts').LiveSettingsInput,
      includeCatalog?: boolean,
    ): Promise<import('@ovh/core/contracts').LiveSettings>;
    voices(
      adapter: string,
      language?: string,
    ): Promise<import('@ovh/core/contracts').LiveVoiceList>;
  };
  approvals?: { get(): ApprovalSettings; set(value: ApprovalSettings): ApprovalSettings };
  browserAuth?: BrowserAuth;
  settings?: (
    request: Request,
    peer?: string,
    valid?: () => boolean,
  ) => Promise<Response | undefined>;
  assets?: (request: Request) => Promise<Response | undefined>;
}

const json = (value: unknown, status = 200) => Response.json(value, { status });
export async function authorizeAudio(
  request: Request,
  options: ApiOptions,
): Promise<RequestIdentity | Response> {
  const boundary = boundaryRejection(request, options);
  if (boundary) return boundary;
  const result = authenticatedOperation(request, options, 'operator');
  if (result instanceof Response) return result;
  return (await liveRejection(options)) ?? result;
}

export async function liveRejection(options: ApiOptions): Promise<Response | undefined> {
  const reason = await options.setup?.issue();
  if (reason) return setupRequired(reason);
}

export function boundaryRejection(request: Request, options: ApiOptions): Response | undefined {
  // A switched-off route answers before anything else, as if the server had never had it.
  const off = options.canvas?.rejection(request);
  if (off) return off;
  const hidden = listenerRejection(request, options.access, Boolean(options.remoteOAuth));
  if (hidden) return hidden;
  if (!checkWebBoundary(request, options.origins))
    return json({ error: 'Foreign Host or Origin' }, 403);
  if (
    options.config.values.auth.mode === 'none' &&
    ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((name) =>
      request.headers.has(name),
    )
  )
    return json({ error: 'Unauthenticated proxy requests are forbidden' }, 403);
}
function authenticate(
  request: Request,
  options: ApiOptions,
  operation: Operation,
): RequestIdentity | Response {
  const bearer = request.headers.has('authorization');
  if (bearer) {
    const access = credential(request, operation, options);
    if (access) return access;
  }
  const auth = options.browserAuth;
  const remote =
    options.access === 'browser' && options.remoteOAuth && remoteOperation(operation)
      ? options.remoteOAuth
      : undefined;
  if (remote && (bearer || !auth?.authenticatedSession(request))) {
    return Response.json(
      { error: 'OAuth access token required' },
      {
        status: 401,
        headers: { 'WWW-Authenticate': remote.challenge(bearer), 'Cache-Control': 'no-store' },
      },
    );
  }
  if (bearer) return json({ error: 'Invalid bearer token' }, 401);
  if (auth && options.access !== 'api') return browserIdentity(auth, request);
  if (options.config.values.auth.mode === 'none' && isLoopback(options.config.values.server.host))
    return { kind: 'local', sender: 'local' };
  return json({ error: 'Bearer token required' }, 401);
}

function browserIdentity(auth: BrowserAuth, request: Request): RequestIdentity | Response {
  const session = auth.authenticate(request);
  if (session instanceof Response) return session;
  return {
    kind: 'operator',
    sender: `${session.claim}:${session.value}`,
    valid: () => Boolean(auth.authenticatedSession(request)),
    watch: (expired) => auth.watch(request, expired),
  };
}

export function authenticatedOperation(
  request: Request,
  options: ApiOptions,
  operation: Operation,
) {
  const identity = authenticate(request, options, operation);
  if (identity instanceof Response) return identity;
  if (!allowed(identity.kind, operation, options.access))
    return json({ error: 'Operation forbidden' }, 403);
  return identity;
}

export function operatorRequest(request: Request, options: ApiOptions): boolean {
  const origin = request.headers.get('origin');
  if (request.headers.has('authorization') || !origin || !options.origins.has(origin)) return false;
  return options.config.values.auth.mode === 'none' || Boolean(options.browserAuth?.actor(request));
}
