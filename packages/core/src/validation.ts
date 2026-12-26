import { InputError } from './contracts';
import * as validators from './generated/validators.js';
import type {
  ConfigLayer,
  McpLayer,
  HooksLayer,
  RuntimeConfig,
  ConnectionRequest,
  Event,
  ExternalInput,
  Record,
  Session,
  AudioControl,
  PendingInput,
  RequestAnswer,
  UserRequestAnswer,
  AgentEvent,
  AgentActivity,
} from './contracts';

function assertValid<T>(
  validator: (value: unknown) => value is T,
  value: unknown,
  name: string,
): T {
  if (!validator(value)) throw new InputError(`Invalid ${name}`);
  return value;
}
function validateHarnessModels<T extends ConfigLayer | RuntimeConfig>(config: T): T {
  for (const agent of Object.values(config.profile?.agents ?? {})) {
    if (agent.harness_model !== undefined && agent.backend !== 'acp')
      throw new Error('harness_model requires an ACP backend');
  }
  return config;
}
const retiredReplyBridge = 'reply_bridge_token_id';
function withoutRetiredReplyBridge(value: unknown, warn?: (message: string) => void): unknown {
  if (!value || typeof value !== 'object' || !('auth' in value)) return value;
  const auth = value.auth;
  if (!auth || typeof auth !== 'object' || !Object.hasOwn(auth, retiredReplyBridge)) return value;
  const retained = { ...auth } as { [key: string]: unknown };
  delete retained[retiredReplyBridge];
  warn?.('Ignoring removed auth.reply_bridge_token_id. Remove it from the configuration.');
  return { ...value, auth: retained };
}
type RetiredProfile = {
  dispatcher?: unknown;
  conversation_title_model?: unknown;
  conversation_titles?: unknown;
  summary?: { [key: string]: unknown };
};
const retiredSummaryKeys = [
  'adapter',
  'model',
  'api_key',
  'credentialSource',
  'reasoningEffort',
  'store',
  'networkIdleMs',
  'inputUsdPerMillion',
  'outputUsdPerMillion',
  'contextWindowTokens',
];
type Warn = (message: string) => void;
/** Titles stay on only where the file itself shows the model that made them. */
function withoutTitleModel(profile: RetiredProfile, warn?: Warn): void {
  const source = profile.conversation_title_model;
  if (source === undefined) return;
  const adapter = profile.summary?.['adapter'];
  const made =
    (source === 'text' && profile.dispatcher !== undefined) ||
    (source === 'summary' && adapter !== undefined && adapter !== 'none');
  delete profile.conversation_title_model;
  const off = !made && profile.conversation_titles === undefined;
  if (off) profile.conversation_titles = false;
  warn?.(
    off
      ? 'Reading conversation_title_model as conversation_titles = false, so titles stay off. Write that line instead.'
      : 'Ignoring conversation_title_model. Titles now use the voice provider. You can delete the line.',
  );
}
function withoutSummaryConnection(profile: RetiredProfile, warn?: Warn): void {
  const { summary } = profile;
  const present = retiredSummaryKeys.filter((key) => summary && Object.hasOwn(summary, key));
  if (!summary || !present.length) return;
  const kept = { ...summary };
  for (const key of present) delete kept[key];
  const off = summary['adapter'] === 'none';
  if (off) kept['enabled'] = false;
  profile.summary = kept;
  warn?.(
    off
      ? 'Reading adapter = "none" in [profile.summary] as enabled = false. Write that line instead.'
      : `Ignoring ${present.join(', ')} in [profile.summary]. Summaries now use the voice provider. You can delete these lines.`,
  );
}
/**
 * Lines of v0.14.0 that chose a model apart from the voice provider must not stop the start, and
 * reading them never turns something on that was off.
 */
function withoutRetiredModels(value: unknown, warn?: Warn): unknown {
  const old = (value as { profile?: RetiredProfile } | null | undefined)?.profile;
  if (!old || typeof old !== 'object') return value;
  const profile = { ...old };
  withoutTitleModel(profile, warn);
  withoutSummaryConnection(profile, warn);
  if (profile.dispatcher !== undefined) {
    delete profile.dispatcher;
    warn?.(
      'Ignoring [profile.dispatcher]. The voice provider now answers typed messages. You can delete the block.',
    );
  }
  return { ...(value as object), profile };
}
type SchemaError = {
  keyword: string;
  instancePath: string;
  params: { additionalProperty?: string };
};
/** Names an unknown field, never its value. */
function assertConfig(value: unknown): ConfigLayer {
  if (validators.ConfigLayer(value)) return value;
  const { errors } = validators.ConfigLayer as { errors?: SchemaError[] };
  // Several errors come from a union, where an unknown field in one branch can mislead.
  const [error, another] = errors ?? [];
  if (error?.keyword !== 'additionalProperties' || another)
    throw new InputError('Invalid configuration');
  const path = [...error.instancePath.split('/').slice(1), error.params.additionalProperty];
  throw new InputError(`Invalid configuration: unknown field ${path.join('.')}`);
}
export function parseConfig(value: unknown, warn?: (message: string) => void): ConfigLayer {
  return validateHarnessModels(
    assertConfig(withoutRetiredModels(withoutRetiredReplyBridge(value, warn), warn)),
  );
}
export const parseConnection = (value: unknown): ConnectionRequest =>
  assertValid(validators.ConnectionRequest, value, 'connection request');
export const parseMcpServerInput = (value: unknown) =>
  assertValid(validators.McpServerInput, value, 'MCP server selection');
export const parseMcpConnectionInput = (value: unknown) =>
  assertValid(validators.McpConnectionInput, value, 'MCP connection settings');
export const parseMcpConnectionCheckInput = (value: unknown) =>
  assertValid(validators.McpConnectionCheckInput, value, 'saved MCP connection check');
export const parseMcpEnabledInput = (value: unknown) =>
  assertValid(validators.McpEnabledInput, value, 'MCP connection availability');
export const parseMcpSelectionInput = (value: unknown) =>
  assertValid(validators.McpSelectionInput, value, 'working folder MCP selection');
export const parseMcpConnectionPreferences = (value: unknown) =>
  assertValid(validators.McpConnectionPreferences, value, 'saved MCP connections');
export const parseEvent = (value: unknown): Event => assertValid(validators.Event, value, 'event');
export const parseSession = (value: unknown): Session =>
  assertValid(validators.Session, value, 'session');
export const parseRecord = (value: unknown): Record =>
  assertValid(validators.Record, value, 'record');
export const parseExternal = (value: unknown): ExternalInput =>
  assertValid(validators.ExternalInput, value, 'external input');

export const parseRuntimeConfig = (value: unknown): RuntimeConfig =>
  validateHarnessModels(assertValid(validators.RuntimeConfig, value, 'effective configuration'));
export const parseAudioControl = (value: unknown): AudioControl =>
  assertValid(validators.AudioControl, value, 'audio control');

export const parsePendingInput = (value: unknown): PendingInput =>
  assertValid(validators.PendingInput, value, 'pending input');
export const parseRequestAnswer = (value: unknown): RequestAnswer =>
  assertValid(validators.RequestAnswer, value, 'request answer');
export const parseAgentEvent = (value: unknown): AgentEvent =>
  assertValid(validators.AgentEvent, value, 'agent event');

export const parseHooks = (value: unknown): HooksLayer =>
  assertValid(validators.HooksLayer, value, 'hooks');

export const parseMcp = (value: unknown): McpLayer =>
  assertValid(validators.McpLayer, value, 'MCP configuration');

export const parseUserRequestAnswer = (value: unknown): UserRequestAnswer =>
  assertValid(validators.UserRequestAnswer, value, 'user request answer');

export const parseNotify = (value: unknown) =>
  assertValid(validators.NotifyInput, value, 'notification');
export const parseWebhookNotice = (value: unknown) =>
  assertValid(validators.WebhookNoticeInput, value, 'webhook notice');
export const parseAsk = (value: unknown) => assertValid(validators.AskInput, value, 'question');
export const parseVoiceStatusInput = (value: unknown) =>
  assertValid(validators.VoiceStatusInput, value, 'voice status input');
export const parseCallControlInput = (value: unknown) =>
  assertValid(validators.CallControlInput, value, 'call control');
export const parseMessageData = (value: unknown) =>
  assertValid(validators.MessageData, value, 'message data');
export const readMessageData = (value: unknown) =>
  validators.MessageData(value) ? value : undefined;
export const parseMessageLookup = (value: unknown) =>
  assertValid(validators.MessageLookup, value, 'message lookup');

export const parseCompactionSummary = (value: unknown) =>
  assertValid(validators.CompactionSummary, value, 'conversation summary');
export const parseSummaryResult = (value: unknown) =>
  assertValid(validators.SummaryResult, value, 'summary result');

export const parseProviderCredentialCheck = (value: unknown) =>
  assertValid(validators.ProviderCredentialCheckInput, value, 'provider credential check');

export const parseAgentKeyBindings = (value: unknown) =>
  assertValid(validators.AgentKeyBindings, value, 'agent key bindings');
export const parseSecretRemoval = (value: unknown) =>
  assertValid(validators.SecretRemoval, value, 'secret removal');
export const parseSecretWrite = (value: unknown) =>
  assertValid(validators.SecretWrite, value, 'secret write');

export const parseAgentActivity = (value: unknown): AgentActivity =>
  assertValid(validators.AgentActivity, value, 'agent activity');

export const parseTranscriptInput = (value: unknown) =>
  assertValid(validators.TranscriptInput, value, 'transcript input');

export const parseApprovalSettings = (value: unknown) =>
  assertValid(validators.ApprovalSettings, value, 'approval settings');

export const parseExternalAgentSubmit = (value: unknown) =>
  assertValid(validators.ExternalAgentSubmitInput, value, 'agent submission');
export const parseAgentTaskInput = (value: unknown) =>
  assertValid(validators.AgentTaskInput, value, 'task lookup');
export const parseAgentResultInput = (value: unknown) =>
  assertValid(validators.AgentResultInput, value, 'result lookup');
export const parseTypedMessageInput = (value: unknown) =>
  assertValid(validators.TypedMessageInput, value, 'typed message');
export const parseAttachmentUpload = (value: unknown) =>
  assertValid(validators.AttachmentUpload, value, 'attachment upload');

export const parseCapabilityChange = (value: unknown) =>
  assertValid(validators.CapabilityChange, value, 'capability change');
export const parseAgentCheck = (value: unknown) =>
  assertValid(validators.AgentCheckInput, value, 'agent check');
export const parseAgentSelection = (value: unknown) =>
  assertValid(validators.AgentSelection, value, 'agent selection');
export const parseAgentModelChange = (value: unknown) =>
  assertValid(validators.AgentModelChange, value, 'agent model change');
export const parseAgentOptionsInput = (value: unknown) =>
  assertValid(validators.AgentOptionsInput, value, 'agent options request');
export const parseAgentModelPreferences = (value: unknown) =>
  assertValid(validators.AgentModelPreferences, value, 'saved agent models');
export const parseCodingAgentTokenChange = (value: unknown) =>
  assertValid(validators.CodingAgentTokenChange, value, 'coding agent token change');

export const parseSetupInput = (value: unknown) =>
  assertValid(validators.SetupInput, value, 'setup input');

export const parseLiveSettingsInput = (value: unknown): import('./contracts').LiveSettingsInput =>
  assertValid(validators.LiveSettingsInput, value, 'Live settings');

export const parseSkillSettingsInput = (value: unknown) =>
  assertValid(validators.SkillSettingsInput, value, 'skill settings');

export const parseCallLimitsInput = (value: unknown): import('./contracts').CallLimitsInput =>
  assertValid(validators.CallLimitsInput, value, 'call limits');
export const parseUpdateCheckPreference = (value: unknown) =>
  assertValid(validators.UpdateCheckPreference, value, 'update check preference');

export function parseCostWarningPreferences(value: unknown) {
  const preferences = assertValid(validators.CostWarningPreferences, value, 'cost warnings');
  try {
    new Intl.DateTimeFormat('en', { timeZone: preferences.timeZone });
  } catch {
    throw new InputError('Choose a named time zone such as UTC or Europe/Berlin');
  }
  return preferences;
}
export const parseEarconSettingsInput = (
  value: unknown,
): import('./contracts').EarconSettingsInput =>
  assertValid(validators.EarconSettingsInput, value, 'sound settings');

export function readLiveUsage(
  value: unknown,
): Extract<import('./contracts').LiveEvent, { type: 'usage' }> | undefined {
  return validators.LiveEvent(value) && value.type === 'usage' ? value : undefined;
}

export const parseLiveAdapterDescriptor = (value: unknown) =>
  assertValid(validators.LiveAdapterDescriptor, value, 'Live adapter descriptor');

export const parseConversationTextModelInput = (value: unknown) =>
  assertValid(validators.ConversationTextModelInput, value, 'conversation text model');

export const parseConversationRename = (value: unknown) =>
  assertValid(validators.ConversationRename, value, 'conversation title');
export const parseConversationOrganization = (value: unknown) =>
  assertValid(validators.ConversationOrganization, value, 'conversation organization');

export const parseConversationFolderName = (value: unknown) =>
  assertValid(validators.ConversationFolderName, value, 'conversation folder name');

export const parseConversationFolderMove = (value: unknown) =>
  assertValid(validators.ConversationFolderMove, value, 'conversation folder assignment');

export const parseArtifactAction = (value: unknown) =>
  assertValid(validators.ArtifactAction, value, 'artifact action');

export const parseArtifactCreate = (value: unknown) =>
  assertValid(validators.ArtifactCreate, value, 'artifact');
export const parseArtifactChange = (value: unknown) =>
  assertValid(validators.ArtifactChange, value, 'artifact change');
export const parseArtifactLookup = (value: unknown) =>
  assertValid(validators.McpArtifactLookup, value, 'artifact lookup');
export const parseArtifactRead = (value: unknown) =>
  assertValid(validators.McpArtifactRead, value, 'artifact lookup');

export const parseFileUpload = (value: unknown) =>
  assertValid(validators.FileUpload, value, 'file upload');
export const parseFileLookup = (value: unknown) =>
  assertValid(validators.FileLookup, value, 'file lookup');

export const parseInboxReadChange = (value: unknown) =>
  assertValid(validators.InboxReadChange, value, 'inbox read preference');

export const parseBrowserDiagnosticBatch = (value: unknown) =>
  assertValid(validators.BrowserDiagnosticBatch, value, 'browser diagnostic batch');
