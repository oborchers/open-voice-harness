import { parseId } from '@ovh/core/contracts';

export type ListenerAccess = 'shared' | 'browser' | 'api';
export type Operation =
  | 'operator'
  | 'artifact'
  | 'events'
  | 'local-operator'
  | 'service-info'
  | 'backend-event'
  | 'agent'
  | 'transfer'
  | 'submit'
  | 'mcp'
  | 'assets'
  | 'secrets'
  | 'setup-read'
  | 'setup-write'
  | 'unlock'
  | 'mcp-settings'
  | 'login'
  | 'account'
  | 'call-control'
  | 'call-end'
  | 'oauth'
  | 'consent';

const operations = new Map<string, Operation>([
  ['GET /v1/setup', 'setup-read'],
  ['POST /v1/setup', 'setup-write'],
  ['GET /v1/settings/capabilities', 'unlock'],
  ['GET /v1/settings/client-access', 'operator'],
  ['PUT /v1/settings/capabilities', 'unlock'],
  ['POST /v1/settings/capabilities/apply', 'unlock'],
  ['POST /v1/settings/coding-agents', 'unlock'],
  ['POST /v1/settings/agent-check', 'unlock'],
  ['PUT /v1/settings/agent-target', 'unlock'],
  ['GET /v1/settings/agent-models', 'operator'],
  ['PUT /v1/settings/agent-models', 'operator'],
  ['POST /v1/settings/agent-options', 'operator'],
  ['GET /v1/session', 'operator'],
  ['POST /v1/browser-diagnostics', 'operator'],
  ['GET /v1/events', 'events'],
  ['GET /v1/audio', 'operator'],
  ['GET /v1/settings/updates', 'operator'],
  ['PUT /v1/settings/updates', 'operator'],
  ['GET /v1/settings/updates/notice', 'operator'],
  ['GET /v1/settings/canvas', 'operator'],
  ['PUT /v1/settings/canvas', 'operator'],
  ['GET /v1/settings/call-limits', 'operator'],
  ['PUT /v1/settings/call-limits', 'operator'],
  ['GET /v1/settings/cost-warnings', 'operator'],
  ['PUT /v1/settings/cost-warnings', 'operator'],
  ['GET /v1/settings/earcons', 'operator'],
  ['PUT /v1/settings/earcons', 'operator'],
  ['GET /v1/settings/live', 'operator'],
  ['GET /v1/settings/voices', 'operator'],
  ['GET /v1/settings/effective', 'operator'],
  ['GET /v1/settings/instructions', 'operator'],
  ['POST /v1/settings/instructions', 'operator'],
  ['GET /v1/settings/skills', 'operator'],
  ['POST /v1/settings/skills', 'operator'],
  ['PUT /v1/settings/skills', 'operator'],
  ['GET /v1/settings/mcp', 'mcp-settings'],
  ['PUT /v1/settings/mcp/connection', 'mcp-settings'],
  ['PUT /v1/settings/mcp/enabled', 'mcp-settings'],
  ['PUT /v1/settings/mcp/selection', 'mcp-settings'],
  ['POST /v1/settings/mcp/check-saved', 'mcp-settings'],
  ['POST /v1/settings/mcp/sign-in', 'mcp-settings'],
  ['POST /v1/settings/mcp/sign-out', 'mcp-settings'],
  ['POST /v1/settings/mcp/reload-tools', 'mcp-settings'],
  ['GET /v1/settings/mcp/callback', 'mcp-settings'],
  ['PUT /v1/settings/live', 'operator'],
  ['GET /v1/settings/approvals', 'operator'],
  ['PUT /v1/settings/approvals', 'operator'],
  ['POST /v1/requests/answer', 'operator'],
  // The user in the browser and a sender with its own credential give the same canvas commands.
  ['GET /v1/canvas', 'artifact'],
  ['POST /v1/canvas/commands', 'artifact'],
  ['GET /v1/decisions', 'operator'],
  ['POST /v1/decisions', 'agent'],
  ['GET /v1/documents', 'artifact'],
  // Orders: a sender lists the names it reaches, the user reads them all. Only the user drops files.
  ['GET /v1/recipients', 'artifact'],
  ['PUT /v1/recipients', 'agent'],
  ['POST /v1/canvas/files', 'operator'],
  ['POST /v1/documents', 'agent'],
  ['GET /v1/inbox', 'operator'],
  ['GET /v1/inbox/status', 'operator'],
  ['POST /v1/inbox/read-all', 'operator'],
  ['POST /v1/inbox/seen', 'operator'],
  ['GET /v1/conversations', 'operator'],
  ['GET /v1/conversations/search', 'operator'],
  ['POST /v1/conversations/folders', 'operator'],
  ['POST /v1/conversations', 'operator'],
  ['GET /v1/openapi.json', 'service-info'],
  ['GET /v1/config/effective', 'service-info'],
  ['POST /v1/session/connections', 'local-operator'],
  ['POST /v1/agents/events', 'backend-event'],
  ['GET /v1/voice/status', 'agent'],
  ['GET /v1/call', 'call-control'],
  ['POST /v1/call/end', 'call-end'],
  ['POST /v1/call/control', 'agent'],
  ['POST /v1/messages/notify', 'agent'],
  ['POST /v1/webhooks/notify', 'agent'],
  ['POST /v1/messages/ask', 'agent'],
  ['POST /v1/messages/get', 'agent'],
  ['POST /v1/messages/cancel', 'agent'],
  ['POST /v1/agents/take', 'agent'],
  ['POST /v1/agents/report', 'agent'],
  ['POST /v1/agents/status', 'agent'],
  ['POST /v1/agents/result', 'agent'],
  ['POST /v1/agents/cancel', 'agent'],
  ['POST /v1/agents/submit', 'submit'],
  ['POST /v1/files', 'agent'],
  ['POST /mcp', 'mcp'],
  ['GET /mcp', 'mcp'],
  ['GET /v1/settings/secrets', 'secrets'],
  ['DELETE /v1/settings/secrets', 'secrets'],
  ['POST /v1/settings/secrets/check', 'secrets'],
  ['GET /settings/secrets', 'secrets'],
  ['POST /settings/secrets', 'secrets'],
  ['GET /auth/login', 'login'],
  ['GET /auth/callback', 'login'],
  ['GET /auth/session', 'account'],
  ['POST /auth/logout', 'login'],
  ['GET /oauth/login', 'login'],
  ['GET /oauth/consent', 'consent'],
  ['POST /oauth/consent', 'consent'],
  ['GET /authorize', 'oauth'],
  ['POST /authorize', 'oauth'],
  ['POST /register', 'oauth'],
  ['POST /token', 'oauth'],
  ['POST /revoke', 'oauth'],
  ['GET /.well-known/oauth-authorization-server', 'oauth'],
  ['GET /.well-known/oauth-protected-resource/mcp', 'oauth'],
]);

function isSettingsPath(path: string): boolean {
  return /^\/settings(?:\/[a-z-]+)?$/.exec(path)?.[0] === path;
}

/** Any well-formed conversation address gets the app, so an unreadable one looks like an unknown one. */
function isConversationViewPath(path: string): boolean {
  return /^\/c\/[A-Za-z0-9_-]{1,64}$/.test(path);
}

/** Views without an ID: the settings pages and the canvas. */
function isFixedViewPath(path: string): boolean {
  return isSettingsPath(path) || path === '/canvas';
}

/** Pages of the app that a browser address can open directly. */
function isAppViewPath(path: string): boolean {
  return isFixedViewPath(path) || isConversationViewPath(path);
}

/** Where sign-in may send the browser back to: a fixed view, or one well-formed conversation ID. */
export function isReturnPath(path: string): boolean {
  if (isFixedViewPath(path)) return true;
  if (!isConversationViewPath(path)) return false;
  try {
    parseId('conv', path.slice(3));
    return true;
  } catch {
    return false;
  }
}

export const displayedCallEnd = /^\/v1\/call\/([A-Za-z0-9_-]+)\/end$/;

const patterns: readonly [RegExp, Operation][] = [
  [/^(GET|DELETE) \/v1\/artifacts\/[^/]+$/, 'artifact'],
  [/^POST \/v1\/artifacts\/[^/]+$/, 'operator'],
  // A sender with its own credential creates and changes a text, as it sends a notice.
  [/^(POST \/v1\/artifacts(\/[^/]+\/open)?|PATCH \/v1\/artifacts\/[^/]+)$/, 'agent'],
  // The user and the sender of a decision both read it; only the user answers.
  [/^GET \/v1\/decisions\/[^/]+$/, 'artifact'],
  [/^POST \/v1\/decisions\/[^/]+\/answer$/, 'operator'],
  [/^POST \/v1\/decisions\/[^/]+\/report$/, 'agent'],
  [/^POST \/v1\/decisions\/[^/]+\/shown$/, 'operator'],
  // The user and the sender of a document both read and finish it.
  [/^GET \/v1\/documents\/[^/]+$/, 'artifact'],
  [/^POST \/v1\/documents\/[^/]+\/finish$/, 'artifact'],
  // The user and the sender of a file both read it.
  [/^GET \/v1\/files\/[^/]+(\/content)?$/, 'artifact'],
  // The secret in the path is the permission, so every listener takes these without sign-in.
  [/^(GET|POST) \/v1\/file-transfers\/[^/]+$/, 'transfer'],
  [/^GET \/v1\/inbox\/[^/]+$/, 'operator'],
  [/^PUT \/v1\/inbox\/[^/]+\/(hide|read-state)$/, 'operator'],
  [/^(GET|PATCH|DELETE) \/v1\/conversations\/[^/]+$/, 'operator'],
  [/^POST \/v1\/conversations\/[^/]+\/(resume|messages|attachments)$/, 'operator'],
  [/^GET \/v1\/conversations\/[^/]+\/(messages|attachments)\/[^/]+$/, 'operator'],
  [/^GET \/v1\/conversations\/[^/]+\/(usage|artifacts)$/, 'operator'],
  [/^(GET|PUT) \/v1\/conversations\/[^/]+\/text-model$/, 'operator'],
  [/^(PATCH|DELETE) \/v1\/conversations\/folders\/[^/]+$/, 'operator'],
  [/^PUT \/v1\/conversations\/[^/]+\/folder$/, 'operator'],
  [/^PATCH \/v1\/conversations\/[^/]+\/organization$/, 'operator'],
  [/^POST \/v1\/conversations\/[^/]+\/messages\/[^/]+\/cancel$/, 'operator'],
  [/^GET \/v1\/conversations\/[^/]+\/remote-tasks$/, 'operator'],
  [/^POST \/v1\/conversations\/[^/]+\/remote-tasks\/[^/]+\/cancel$/, 'operator'],
  [/^GET \/(?:index\.html|client\.(?:js|css)|worklet\.js|ASSET-LICENSES\.txt)?$/, 'assets'],
  [/^GET \/manifest\.webmanifest$/, 'assets'],
  [
    /^GET \/assets\/[a-f0-9]{64}\/(?:client\.(?:js|css)|worklet\.js|ASSET-LICENSES\.txt|manifest\.webmanifest|icons\/ovh-(180|192|512)\.png|vad\/silero_vad_v6\.3\.onnx|ort\/ort-wasm-simd-threaded\.(mjs|wasm)|earcons\/(dialing|ready|ended|lost|restored|standby|wake|working|done)\.wav)$/,
    'assets',
  ],
  [
    /^GET (?:\/assets\/[a-f0-9]{64})?\/pdf\/(?:pdf(?:\.worker)?\.min\.mjs|wasm\/(?:jbig2|openjpeg|qcms_bg)\.wasm|standard_fonts\/[A-Za-z-]+\.(?:pfb|ttf))$/,
    'assets',
  ],
  [/^GET \/icons\/ovh-(180|192|512)\.png$/, 'assets'],
  [/^GET \/vad\/silero_vad_v6\.3\.onnx$/, 'assets'],
  [/^GET \/ort\/ort-wasm-simd-threaded\.(mjs|wasm)$/, 'assets'],
  [
    /^GET \/earcons\/(?:custom\/[a-f0-9]{64}|dialing|ready|ended|lost|restored|standby|wake|working|done)\.wav$/,
    'assets',
  ],
];

export function operationFor(request: Request): Operation | undefined {
  const path = new URL(request.url).pathname;
  const operation = `${request.method} ${path}`;
  return (
    operations.get(operation) ??
    (request.method === 'POST' && displayedCallEnd.test(path) ? 'call-control' : undefined) ??
    (request.method === 'GET' && isAppViewPath(path) ? 'assets' : undefined) ??
    patterns.find(([pattern]) => pattern.test(operation))?.[1]
  );
}

const browserOperations = new Set<Operation>([
  'operator',
  'events',
  'assets',
  'secrets',
  'setup-read',
  'unlock',
  'mcp-settings',
  'login',
  'account',
  'call-control',
  'call-end',
  'artifact',
  'transfer',
]);
const remoteOperations = new Set<Operation>(['agent', 'submit', 'mcp', 'artifact']);
const localOperations = new Set<Operation>([
  'service-info',
  'local-operator',
  'backend-event',
  'call-end',
  'transfer',
  ...remoteOperations,
]);

export function remoteOperation(operation: Operation): boolean {
  return remoteOperations.has(operation);
}

export function oauthRoute(request: Request, operation: Operation): boolean {
  return (
    operation === 'oauth' ||
    operation === 'consent' ||
    new URL(request.url).pathname === '/oauth/login'
  );
}

export function listenerRejection(
  request: Request,
  access: ListenerAccess = 'shared',
  remote = false,
): Response | undefined {
  const operation = operationFor(request);
  if (operation !== undefined) {
    if (oauthRoute(request, operation)) {
      if (access === 'browser' && remote) return;
    } else if (access === 'shared') return;
    else if (access === 'api' && localOperations.has(operation)) return;
    else if (
      access === 'browser' &&
      (browserOperations.has(operation) || (remote && remoteOperation(operation)))
    )
      return;
  }
  return Response.json({ error: 'Route not found' }, { status: 404 });
}

const agentTools = new Set([
  'voice_status',
  'call_control',
  'notify',
  'ask',
  'messages/get',
  'messages/cancel',
  'agent_status',
  'agent_result',
  'agent_cancel',
  'artifact_create',
  'artifact_read',
  'artifact_open',
  'artifact_edit',
  'artifact_delete',
  'file_upload',
  'file_download',
  'decision_put',
  'decision_read',
  'decision_report',
  'recipients_put',
  'canvas',
  'document_put',
  'document_read',
  'document_finish',
]);

export function allowedMcpTool(
  name: unknown,
  access?: { submit: boolean; loopback?: true; mailbox?: object },
): boolean {
  if (!access || typeof name !== 'string') return false;
  if (name === 'agent_submit') return access.submit;
  // Also not for a caller on this computer without a token: taking needs the token of the agent.
  if (name === 'agent_take' || name === 'agent_report' || name === 'agent_turn')
    return access.mailbox !== undefined;
  return access.loopback === true || agentTools.has(name);
}

export function allowed(
  kind: 'operator' | 'local' | 'local-token' | 'oauth-client',
  operation: Operation,
  listener: ListenerAccess = 'shared',
): boolean {
  switch (kind) {
    case 'operator':
      return listener !== 'api' && (browserOperations.has(operation) || operation === 'consent');
    case 'local':
      return (
        listener === 'shared' &&
        operation !== 'submit' &&
        operation !== 'consent' &&
        operation !== 'oauth'
      );
    case 'local-token':
      return localAgentAllowed(operation, listener);
    case 'oauth-client':
      return listener === 'browser' && remoteOperation(operation);
  }
}

function localAgentAllowed(operation: Operation, listener: ListenerAccess): boolean {
  if (listener === 'browser') return false;
  if (operation === 'events') return listener === 'shared';
  return localOperations.has(operation) && operation !== 'local-operator';
}
