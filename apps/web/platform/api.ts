import { historyPath, readWhole, type HistoryRead } from './history-read';
import { readInbox, type InboxAccess } from './inbox-api';
import type {
  AgentCheck,
  CapabilityChange,
  CapabilitySettings,
  ClientAccessSettings,
  CodingAgentTokenChange,
  CodingAgentTokenResult,
  Task,
  UserRequestAnswer,
  McpSettings,
  McpConnectionInput,
  McpConnectionChange,
  McpConnectionCheck,
  McpConnectionCheckInput,
  McpEnabledInput,
  McpSelectionInput,
  McpSignIn,
  McpToolReload,
} from '@ovh/core/contracts';
import type {
  AttachmentId,
  CallEnd,
  CallLimits,
  CallLimitsInput,
  CostWarningPreferences,
  CostWarnings,
  UpdateCheckPreference,
  UpdateSettings,
  CallStatus,
  BrowserEffectiveConfig,
  InstructionSettings,
  SkillSettings,
  SkillSettingsInput,
  RuleFiles,
  Conversation,
  ConversationTextModelSettings,
  ConversationAttachment,
  ConversationFolder,
  ConversationFolderPage,
  ConversationOrganization,
  TypedMessage,
  TypedMessageInput,
  ConversationPage,
  ConversationSearchPage,
  ConversationSelection,
  ConversationView,
  ConversationUsage,
  SetupInput,
  SetupResult,
  SecretSlotList,
  ProviderCredentialCheck,
  SetupStatus,
  TranscriptEntry,
} from '@ovh/core/contracts';

const liveSettingsPath = (includeCatalog = true, refresh = false) =>
  refresh && includeCatalog
    ? '/v1/settings/live?refresh=true'
    : includeCatalog
      ? '/v1/settings/live'
      : '/v1/settings/live?catalog=false';

export interface Api {
  capabilities(): Promise<CapabilitySettings>;
  clientAccess(): Promise<ClientAccessSettings>;
  changeCapabilities(change: CapabilityChange): Promise<CapabilitySettings>;
  applyCapabilities(): Promise<CapabilitySettings>;
  selectAgent(agent: string | null): Promise<CapabilitySettings>;
  checkAgent(agent: string): Promise<AgentCheck>;
  codingAgentToken(change: CodingAgentTokenChange): Promise<CodingAgentTokenResult>;
  setupStatus(): Promise<SetupStatus>;
  /** Provider uses and credential sources. Stored values are never returned. */
  secrets(): Promise<SecretSlotList>;
  saveSecret(reference: string, value: string, target: string, separate: boolean): Promise<void>;
  checkSecret(reference: string, target: string): Promise<ProviderCredentialCheck>;
  effectiveConfig(): Promise<BrowserEffectiveConfig>;
  ruleFiles(): Promise<RuleFiles>;
  instructions(): Promise<InstructionSettings>;
  reloadInstructions(): Promise<InstructionSettings>;
  skillSettings(): Promise<SkillSettings>;
  reloadSkills(): Promise<SkillSettings>;
  saveSkillSettings(input: SkillSettingsInput): Promise<SkillSettings>;
  mcpSettings(): Promise<McpSettings>;
  mcpSaveConnection(input: McpConnectionInput): Promise<McpConnectionChange>;
  mcpSetEnabled(input: McpEnabledInput): Promise<McpConnectionChange>;
  mcpSetSelected(input: McpSelectionInput): Promise<McpConnectionChange>;
  mcpCheckSaved(input: McpConnectionCheckInput): Promise<McpConnectionCheck>;
  mcpSignIn(server: string): Promise<McpSignIn>;
  mcpSignOut(server: string): Promise<void>;
  mcpReloadTools(server: string): Promise<McpToolReload>;
  saveSetup(input: SetupInput): Promise<SetupResult>;
  callLimits(): Promise<CallLimits>;
  saveCallLimits(value: CallLimitsInput): Promise<CallLimits>;
  costWarnings(includeDisabled: boolean, signal?: AbortSignal): Promise<CostWarnings>;
  saveCostWarnings(value: CostWarningPreferences): Promise<CostWarnings>;
  updateSettings(): Promise<UpdateSettings>;
  saveUpdateSettings(value: UpdateCheckPreference): Promise<UpdateSettings>;
  earconSettings(): Promise<import('@ovh/core/contracts').EarconSettings>;
  saveEarconSettings(
    value: import('@ovh/core/contracts').EarconSettingsInput,
  ): Promise<import('@ovh/core/contracts').EarconSettings>;
  liveSettings(
    includeCatalog?: boolean,
    refresh?: boolean,
  ): Promise<import('@ovh/core/contracts').LiveSettings>;
  saveLiveSettings(
    value: import('@ovh/core/contracts').LiveSettingsInput,
    includeCatalog?: boolean,
  ): Promise<import('@ovh/core/contracts').LiveSettings>;
  setApprovalMode(mode: 'ask' | 'auto'): Promise<void>;
  callStatus(signal?: AbortSignal): Promise<CallStatus>;
  endDisplayedCall(id: string): Promise<CallEnd>;
  inbox: InboxAccess;
  conversations(cursor?: number, folderId?: number, archived?: boolean): Promise<ConversationPage>;
  conversationFolders(cursor?: number): Promise<ConversationFolderPage>;
  createConversationFolder(name: string): Promise<ConversationFolder>;
  renameConversationFolder(id: number, name: string): Promise<ConversationFolder>;
  deleteConversationFolder(id: number): Promise<ConversationFolder>;
  moveConversation(id: string, folderId: number | null): Promise<Conversation>;
  organizeConversation(id: string, change: ConversationOrganization): Promise<Conversation>;
  searchConversations(
    query: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<ConversationSearchPage>;
  /** All transcript pages of one conversation, oldest first. Reading selects nothing. */
  view(
    id: string,
    options?: { includeAttachmentStatus: boolean },
  ): Promise<{ conversation: Conversation; entries: TranscriptEntry[] }>;
  /** One bounded read of a transcript, oldest entry first. It reads and selects nothing else. */
  window(id: string, read: HistoryRead, signal?: AbortSignal): Promise<ConversationView>;
  conversationUsage(id: string, signal?: AbortSignal): Promise<ConversationUsage>;
  conversationTextModel(id: string): Promise<ConversationTextModelSettings>;
  saveConversationTextModel(
    id: string,
    model: string | null,
  ): Promise<ConversationTextModelSettings>;
  saveConversationTextEffort(
    id: string,
    reasoningEffort: string | null,
  ): Promise<ConversationTextModelSettings>;
  create(reuseEmpty?: boolean): Promise<ConversationSelection>;
  rename(id: string, title: string): Promise<Conversation>;
  resume(id: string): Promise<ConversationSelection>;
  /** Unfinished tasks block deletion and are returned instead. */
  remove(id: string): Promise<{ busy?: Task[] }>;
  answer(answer: UserRequestAnswer): Promise<void>;
  upload(
    conversation: string,
    file: { file: Blob; name: string; mediaType: string },
    key: string,
  ): Promise<AttachmentId>;
  message(conversation: string, id: string): Promise<TypedMessage>;
  downloadAttachment(conversation: string, id: AttachmentId): Promise<Blob>;
  cancelMessage(conversation: string, id: string): Promise<TypedMessage>;
  /** Accepted at once; progress arrives on the event stream. */
  send(conversation: string, input: TypedMessageInput, key: string): Promise<void>;
  /** Whether agents currently act without asking. */
  approvalMode(): Promise<'ask' | 'auto'>;
  /** "none" is an unprotected loopback server, the others use browser sign-in. */
  auth(): Promise<'none' | 'signed-in' | 'signed-out'>;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** The server's own explanation, when it gave one. */
    readonly reason?: string,
    readonly code?: string,
  ) {
    super(reason ?? `Request failed with status ${status}`);
  }
}
const base = '/v1/conversations';
const folders = `${base}/folders`;
const mcpSettings = '/v1/settings/mcp';

async function failure(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; code?: unknown };
  return new ApiError(
    response.status,
    typeof body.error === 'string' && response.status < 500 ? body.error : undefined,
    typeof body.code === 'string' ? body.code : undefined,
  );
}
async function jsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) throw await failure(response);
  return (await response.json()) as T;
}
async function base64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

async function saveSetup(fetch: typeof globalThis.fetch, input: SetupInput): Promise<SetupResult> {
  const response = await fetch('/v1/setup', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as SetupResult;
}

function secretForm(fetch: typeof globalThis.fetch, path: string, fields: Record<string, string>) {
  return fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    body: new URLSearchParams(fields),
  });
}

type Json = <T>(path: string, method?: string, body?: unknown) => Promise<T>;

function capabilityApi(
  json: Json,
): Pick<
  Api,
  | 'capabilities'
  | 'clientAccess'
  | 'changeCapabilities'
  | 'applyCapabilities'
  | 'codingAgentToken'
  | 'selectAgent'
  | 'checkAgent'
> {
  return {
    capabilities: () => json('/v1/settings/capabilities'),
    clientAccess: () => json('/v1/settings/client-access'),
    changeCapabilities: (change) => json('/v1/settings/capabilities', 'PUT', change),
    applyCapabilities: () => json('/v1/settings/capabilities/apply', 'POST', {}),
    selectAgent: (agent) => json('/v1/settings/agent-target', 'PUT', { agent }),
    checkAgent: (agent) => json('/v1/settings/agent-check', 'POST', { agent }),
    codingAgentToken: (change) => json('/v1/settings/coding-agents', 'POST', change),
  };
}

function secretApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'secrets' | 'saveSecret' | 'checkSecret'> {
  return {
    secrets: () => json('/v1/settings/secrets'),
    async saveSecret(reference, value, target, separate) {
      const response = await secretForm(fetch, '/settings/secrets', {
        reference,
        value,
        target,
        ...(separate ? { separate: 'true' } : {}),
      });
      if (!response.ok) throw new ApiError(response.status);
    },
    async checkSecret(reference, target) {
      return jsonResponse<ProviderCredentialCheck>(
        await fetch('/v1/settings/secrets/check', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference, target }),
        }),
      );
    },
  };
}

function voiceSettingsApi(
  json: Json,
): Pick<
  Api,
  | 'earconSettings'
  | 'saveEarconSettings'
  | 'liveSettings'
  | 'saveLiveSettings'
  | 'callLimits'
  | 'saveCallLimits'
  | 'updateSettings'
  | 'saveUpdateSettings'
> {
  return {
    callLimits: () => json('/v1/settings/call-limits'),
    saveCallLimits: (value) => json('/v1/settings/call-limits', 'PUT', value),
    updateSettings: () => json('/v1/settings/updates'),
    saveUpdateSettings: (value) => json('/v1/settings/updates', 'PUT', value),
    earconSettings: () => json('/v1/settings/earcons'),
    saveEarconSettings: (value) => json('/v1/settings/earcons', 'PUT', value),
    liveSettings: (includeCatalog, refresh) => json(liveSettingsPath(includeCatalog, refresh)),
    saveLiveSettings: (value, includeCatalog) =>
      json(liveSettingsPath(includeCatalog), 'PUT', value),
  };
}

function mcpSettingsApi(
  json: Json,
): Pick<
  Api,
  | 'mcpSettings'
  | 'mcpSaveConnection'
  | 'mcpSetEnabled'
  | 'mcpSetSelected'
  | 'mcpCheckSaved'
  | 'mcpSignIn'
  | 'mcpSignOut'
  | 'mcpReloadTools'
> {
  return {
    mcpSettings: () => json(mcpSettings),
    mcpSaveConnection: (input) => json(`${mcpSettings}/connection`, 'PUT', input),
    mcpSetEnabled: (input) => json(`${mcpSettings}/enabled`, 'PUT', input),
    mcpSetSelected: (input) => json(`${mcpSettings}/selection`, 'PUT', input),
    mcpCheckSaved: (input) => json(`${mcpSettings}/check-saved`, 'POST', input),
    mcpSignIn: (server) => json(`${mcpSettings}/sign-in`, 'POST', { server }),
    mcpReloadTools: (server) => json(`${mcpSettings}/reload-tools`, 'POST', { server }),
    async mcpSignOut(server) {
      await json(`${mcpSettings}/sign-out`, 'POST', { server });
    },
  };
}

function callControlApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'callStatus' | 'endDisplayedCall'> {
  return {
    callStatus: (signal) =>
      fetch('/v1/call', { credentials: 'same-origin', ...(signal ? { signal } : {}) }).then(
        jsonResponse<CallStatus>,
      ),
    endDisplayedCall: (id) => json(`/v1/call/${encodeURIComponent(id)}/end`, 'POST'),
  };
}

function conversationReads(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<
  Api,
  | 'conversations'
  | 'inbox'
  | 'organizeConversation'
  | 'searchConversations'
  | 'view'
  | 'window'
  | 'conversationTextModel'
  | 'saveConversationTextModel'
  | 'saveConversationTextEffort'
  | 'conversationUsage'
  | 'downloadAttachment'
> &
  ReturnType<typeof conversationFolderApi> {
  return {
    ...conversationFolderApi(json),
    conversationTextModel: (id) => json(`${base}/${id}/text-model`),
    saveConversationTextModel: (id, model) => json(`${base}/${id}/text-model`, 'PUT', { model }),
    saveConversationTextEffort: (id, reasoningEffort) =>
      json(`${base}/${id}/text-model`, 'PUT', { reasoningEffort }),

    inbox: readInbox(fetch, jsonResponse),
    organizeConversation: (id, change) => json(`${base}/${id}/organization`, 'PATCH', change),
    conversations: (cursor, folderId, archived) => {
      const params = new URLSearchParams();
      if (cursor !== undefined) params.set('cursor', String(cursor));
      if (folderId !== undefined) params.set('folderId', String(folderId));
      if (archived) params.set('archived', 'true');
      return json(params.size ? `${base}?${params}` : base);
    },
    searchConversations: (query, cursor, signal) => {
      const params = new URLSearchParams({ q: query });
      if (cursor) params.set('cursor', cursor);
      return fetch(`${base}/search?${params}`, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<ConversationSearchPage>);
    },
    view: (id, options) =>
      readWhole((after) =>
        json(
          historyPath(
            base,
            id,
            { after },
            {
              limit: 100,
              attachmentStatus: options?.includeAttachmentStatus === true,
            },
          ),
        ),
      ),
    window: (id, read, signal) =>
      fetch(historyPath(base, id, read), {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<ConversationView>),
    async downloadAttachment(conversation, id) {
      const path = `${base}/${encodeURIComponent(conversation)}/attachments/${encodeURIComponent(id)}`;
      const response = await fetch(path, { method: 'GET', credentials: 'same-origin' });
      if (!response.ok) throw await failure(response);
      return response.blob();
    },
    conversationUsage: (id, signal) =>
      fetch(`${base}/${encodeURIComponent(id)}/usage`, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<ConversationUsage>),
  };
}

function conversationFolderApi(
  json: Json,
): Pick<
  Api,
  | 'conversationFolders'
  | 'createConversationFolder'
  | 'renameConversationFolder'
  | 'deleteConversationFolder'
  | 'moveConversation'
> {
  return {
    conversationFolders: (cursor) =>
      json(cursor === undefined ? folders : `${folders}?cursor=${cursor}`),
    createConversationFolder: (name) => json(folders, 'POST', { name }),
    renameConversationFolder: (id, name) => json(`${folders}/${id}`, 'PATCH', { name }),
    deleteConversationFolder: (id) => json(`${folders}/${id}`, 'DELETE'),
    moveConversation: (id, folderId) => json(`${base}/${id}/folder`, 'PUT', { folderId }),
  };
}

export function httpApi(
  fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
  key: () => string = () => crypto.randomUUID(),
): Api {
  const request = (path: string, method = 'GET', body?: unknown, idempotency?: string) =>
    fetch(path, {
      method,
      credentials: 'same-origin',
      ...(method === 'GET' ? {} : { headers: { 'Idempotency-Key': idempotency ?? key() } }),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  async function json<T>(
    path: string,
    method?: string,
    body?: unknown,
    idempotency?: string,
  ): Promise<T> {
    return jsonResponse<T>(await request(path, method, body, idempotency));
  }
  return {
    ...capabilityApi(json),
    ...secretApi(fetch, json),
    setupStatus: () => json('/v1/setup'),
    effectiveConfig: () => json('/v1/settings/effective'),
    ruleFiles: () => json('/v1/settings/rule-files'),
    instructions: () => json('/v1/settings/instructions'),
    reloadInstructions: () => json('/v1/settings/instructions', 'POST'),
    skillSettings: () => json('/v1/settings/skills'),
    reloadSkills: () => json('/v1/settings/skills', 'POST'),
    saveSkillSettings: (input) => json('/v1/settings/skills', 'PUT', input),
    ...mcpSettingsApi(json),
    ...callControlApi(fetch, json),
    saveSetup: (input) => saveSetup(fetch, input),
    ...voiceSettingsApi(json),
    costWarnings: (includeDisabled, signal) =>
      fetch(`/v1/settings/cost-warnings${includeDisabled ? '?includeDisabled=true' : ''}`, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<CostWarnings>),
    saveCostWarnings: (value) => json('/v1/settings/cost-warnings', 'PUT', value),
    async setApprovalMode(mode) {
      await json('/v1/settings/approvals', 'PUT', { mode });
    },
    ...conversationReads(fetch, json),
    create: (reuseEmpty) => json(reuseEmpty ? `${base}?reuseEmpty=true` : base, 'POST'),
    rename: (id, title) => json(`${base}/${id}`, 'PATCH', { title }),
    resume: (id) => json(`${base}/${id}/resume`, 'POST'),
    async remove(id) {
      const response = await request(`${base}/${id}`, 'DELETE');
      if (response.status === 409) {
        const conflict = (await response.json()) as { tasks?: Task[] };
        if (conflict.tasks) return { busy: conflict.tasks };
      }
      if (!response.ok) throw new ApiError(response.status);
      return {};
    },
    async answer(value) {
      await json('/v1/requests/answer', 'POST', value);
    },
    async upload(conversation, { file, name, mediaType }, idempotency) {
      const body = { name, mediaType, data: await base64(file) };
      const path = `${base}/${conversation}/attachments`;
      return (await json<ConversationAttachment>(path, 'POST', body, idempotency)).id;
    },
    message: (conversation, id) => json(`${base}/${conversation}/messages/${id}`),
    cancelMessage: (conversation, id) =>
      json(`${base}/${conversation}/messages/${id}/cancel`, 'POST'),
    async send(conversation, input, idempotency) {
      await json(`${base}/${conversation}/messages`, 'POST', input, idempotency);
    },
    async approvalMode() {
      return (await json<{ mode: 'ask' | 'auto' }>('/v1/settings/approvals')).mode;
    },
    async auth() {
      const response = await request('/auth/session');
      if (response.status === 404) return 'none';
      return response.ok ? 'signed-in' : 'signed-out';
    },
  };
}
