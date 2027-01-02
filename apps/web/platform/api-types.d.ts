import { type HistoryRead } from './history-read';
import { type CanvasApi } from './api-canvas';
import { type InboxAccess } from './inbox-api';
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
  CanvasPreview,
  UpdateCheckPreference,
  UpdateNotice,
  UpdateSettings,
  CallStatus,
  BrowserEffectiveConfig,
  InstructionSettings,
  SkillSettings,
  SkillSettingsInput,
  Conversation,
  ConversationTextModelSettings,
  ConversationFolder,
  ConversationFolderPage,
  ConversationOrganization,
  TypedMessage,
  TypedMessageInput,
  Artifact,
  ArtifactAction,
  ArtifactNew,
  ConversationPage,
  ConversationSearchPage,
  ConversationSelection,
  ConversationView,
  ConversationUsage,
  ConversationArtifacts,
  RemoteTaskEnd,
  RemoteTaskList,
  SetupInput,
  SetupResult,
  SecretSlotList,
  AgentModelChange,
  AgentModelList,
  AgentOptions,
  AgentOptionsInput,
  ProviderCredentialCheck,
  SetupStatus,
  TranscriptEntry,
} from '@ovh/core/contracts';

export interface Api extends CanvasApi {
  capabilities(): Promise<CapabilitySettings>;
  clientAccess(): Promise<ClientAccessSettings>;
  changeCapabilities(change: CapabilityChange): Promise<CapabilitySettings>;
  applyCapabilities(): Promise<CapabilitySettings>;
  selectAgent(agent: string | null): Promise<CapabilitySettings>;
  checkAgent(agent: string): Promise<AgentCheck>;
  /** What is saved per agent. A signed-in operator may change it from anywhere. */
  agentModels(): Promise<AgentModelList>;
  saveAgentModel(change: AgentModelChange): Promise<AgentModelList>;
  agentOptions(input: AgentOptionsInput, signal?: AbortSignal): Promise<AgentOptions>;
  codingAgentToken(change: CodingAgentTokenChange): Promise<CodingAgentTokenResult>;
  setupStatus(): Promise<SetupStatus>;
  /** Provider uses and credential sources. Stored values are never returned. */
  secrets(): Promise<SecretSlotList>;
  saveSecret(reference: string, value: string, target: string, separate: boolean): Promise<void>;
  checkSecret(reference: string, target: string): Promise<ProviderCredentialCheck>;
  /** Deletes the key of an agent. */
  removeSecret(reference: string): Promise<SecretSlotList>;
  effectiveConfig(): Promise<BrowserEffectiveConfig>;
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
  canvasPreview(): Promise<CanvasPreview>;
  saveCanvasPreview(value: CanvasPreview): Promise<CanvasPreview>;
  updateSettings(): Promise<UpdateSettings>;
  updateNotice(): Promise<UpdateNotice>;
  saveUpdateSettings(value: UpdateCheckPreference): Promise<UpdateSettings>;
  earconSettings(): Promise<import('@ovh/core/contracts').EarconSettings>;
  saveEarconSettings(
    value: import('@ovh/core/contracts').EarconSettingsInput,
  ): Promise<import('@ovh/core/contracts').EarconSettings>;
  liveSettings(
    includeCatalog?: boolean,
    refresh?: boolean,
  ): Promise<import('@ovh/core/contracts').LiveSettings>;
  liveVoices(
    adapter: string,
    language?: string,
  ): Promise<import('@ovh/core/contracts').LiveVoiceList>;
  saveLiveSettings(
    value: import('@ovh/core/contracts').LiveSettingsInput,
    includeCatalog?: boolean,
  ): Promise<import('@ovh/core/contracts').LiveSettings>;
  setApprovalMode(mode: 'ask' | 'auto'): Promise<void>;
  callStatus(signal?: AbortSignal): Promise<CallStatus>;
  endDisplayedCall(id: string): Promise<CallEnd>;
  inbox: InboxAccess;
  conversations(
    cursor?: number,
    folderId?: number,
    archived?: boolean,
    signal?: AbortSignal,
  ): Promise<ConversationPage>;
  /** Title and place of one conversation, listed or not. */
  conversation(id: string, signal?: AbortSignal): Promise<Conversation>;
  conversationFolders(cursor?: number, signal?: AbortSignal): Promise<ConversationFolderPage>;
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
  conversationArtifacts(id: string, signal?: AbortSignal): Promise<ConversationArtifacts>;
  conversationTextModel(id: string): Promise<ConversationTextModelSettings>;
  saveConversationTextModel(
    id: string,
    model: string | null,
  ): Promise<ConversationTextModelSettings>;
  saveConversationTextEffort(
    id: string,
    reasoningEffort: string | null,
  ): Promise<ConversationTextModelSettings>;
  /** `unlessCallRunning`: refused with code `call_running` while a call runs. */
  create(reuseEmpty?: boolean, unlessCallRunning?: boolean): Promise<ConversationSelection>;
  rename(id: string, title: string): Promise<Conversation>;
  resume(id: string, unlessCallRunning?: boolean): Promise<ConversationSelection>;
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
  /** The open tasks of other systems in one conversation. */
  remoteTasks(conversation: string, signal?: AbortSignal): Promise<RemoteTaskList>;
  endRemoteTask(conversation: string, call: string): Promise<RemoteTaskEnd>;
  /** Opens or closes a shown text on every device. */
  artifact(id: string, input: ArtifactAction): Promise<Artifact>;
  /** Starts a text of the user's own, which the server shows at once. */
  newArtifact(input: ArtifactNew): Promise<Artifact>;
  /** Removes a shown text for good, on every device. */
  deleteArtifact(id: string): Promise<void>;
  /** Accepted at once; progress arrives on the event stream. */
  send(conversation: string, input: TypedMessageInput, key: string): Promise<void>;
  /** Whether agents currently act without asking. */
  approvalMode(): Promise<'ask' | 'auto'>;
  /** "none" is an unprotected loopback server, the others use browser sign-in. */
  auth(): Promise<'none' | 'signed-in' | 'signed-out'>;
}
export type Json = <T>(path: string, method?: string, body?: unknown) => Promise<T>;
