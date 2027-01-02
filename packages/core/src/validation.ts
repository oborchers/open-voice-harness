import { describeInvalidInput, InvalidInput, type SchemaIssue } from './contracts';
import * as validators from './generated/validators.js';
import type {
  ConfigLayer,
  McpLayer,
  HooksLayer,
  RuntimeConfig,
  ConnectionRequest,
  Event,
  FolderEvent,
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
  if (!validator(value)) throw rejection(validator, name);
  return value;
}
/** Reads what the validator found and drops it, because it refers to the rejected input. */
function rejection(validator: object, name: string): InvalidInput {
  const checked = validator as { errors?: SchemaIssue[] | null };
  const found = new InvalidInput(describeInvalidInput(`Invalid ${name}`, checked.errors));
  checked.errors = null;
  return found;
}
/** Rules that the schema cannot state. */
function validateAgents<T extends ConfigLayer | RuntimeConfig>(config: T): T {
  const takers = new Map<string, string>();
  for (const [name, agent] of Object.entries(config.profile?.agents ?? {})) {
    if (agent.harness_model !== undefined && agent.backend !== 'acp')
      throw new Error('harness_model requires an ACP backend');
    if (agent.backend !== 'pull') continue;
    // The sender of a token names the one agent whose tasks it takes.
    const sender = agent.sender ?? name;
    const other = takers.get(sender);
    if (other)
      throw new Error(`Agents ${other} and ${name} share the sender ${sender}. Give each its own.`);
    takers.set(sender, name);
  }
  return config;
}
/** Names an unknown field by its dotted path, as the setting is written. */
function assertConfig(value: unknown): ConfigLayer {
  if (validators.ConfigLayer(value)) return value;
  const { errors } = validators.ConfigLayer as { errors?: SchemaIssue[] };
  // Several errors come from a union, where an unknown field in one branch can mislead.
  const [error, another] = errors ?? [];
  if (error?.keyword !== 'additionalProperties' || another)
    throw rejection(validators.ConfigLayer, 'configuration');
  const { additionalProperty } = error.params as { additionalProperty?: string };
  const path = [...error.instancePath.split('/').slice(1), additionalProperty];
  throw new InvalidInput(`Invalid configuration: unknown field ${path.join('.')}`);
}
export function parseConfig(value: unknown): ConfigLayer {
  return validateAgents(assertConfig(value));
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
export const parseFolderEvent = (value: unknown): FolderEvent =>
  assertValid(validators.FolderEvent, value, 'folder event');
export const parseSession = (value: unknown): Session =>
  assertValid(validators.Session, value, 'session');
export const parseRecord = (value: unknown): Record =>
  assertValid(validators.Record, value, 'record');
export const parseExternal = (value: unknown): ExternalInput =>
  assertValid(validators.ExternalInput, value, 'external input');

export const parseRuntimeConfig = (value: unknown): RuntimeConfig =>
  validateAgents(assertValid(validators.RuntimeConfig, value, 'effective configuration'));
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
// TRANSITION CODE: messages stored before this release can carry the removed `sharedTopic` tag,
// which would make them unreadable. Delete after the next release.
function withoutSharedTag(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !('sharedTopic' in value)) return value;
  const data: { [key: string]: unknown } = { ...value };
  delete data['sharedTopic'];
  return data;
}
export const parseMessageData = (value: unknown) =>
  assertValid(validators.MessageData, withoutSharedTag(value), 'message data');
export const readMessageData = (value: unknown) => {
  const data = withoutSharedTag(value);
  return validators.MessageData(data) ? data : undefined;
};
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
export const parseAgentTakeInput = (value: unknown) =>
  assertValid(validators.AgentTakeInput, value, 'task request');
export const parseAgentTurnInput = (value: unknown) =>
  assertValid(validators.AgentTurnInput, value, 'session turn');
export const parseAgentReportInput = (value: unknown) =>
  assertValid(validators.AgentReportInput, value, 'task report');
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
export const parseCanvasCommand = (value: unknown) =>
  assertValid(validators.CanvasCommand, value, 'canvas command');
export const parseCanvasPreview = (value: unknown) =>
  assertValid(validators.CanvasPreview, value, 'canvas preview setting');
export const parseUpdateCheckPreference = (value: unknown) =>
  assertValid(validators.UpdateCheckPreference, value, 'update check preference');

export function parseCostWarningPreferences(value: unknown) {
  const preferences = assertValid(validators.CostWarningPreferences, value, 'cost warnings');
  try {
    new Intl.DateTimeFormat('en', { timeZone: preferences.timeZone });
  } catch {
    throw new InvalidInput(
      'Choose a named time zone such as UTC or Europe/Berlin in field timeZone',
    );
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
export const parseArtifactOpen = (value: unknown) =>
  assertValid(validators.ArtifactOpen, value, 'artifact opening');
export const parseArtifactChange = (value: unknown) =>
  assertValid(validators.ArtifactChange, value, 'artifact change');
export const parseArtifactLookup = (value: unknown) =>
  assertValid(validators.McpArtifactLookup, value, 'artifact lookup');
export const parseDecisionPut = (value: unknown) =>
  assertValid(validators.DecisionPut, value, 'decision');
export const parseDecisionAnswer = (value: unknown) =>
  assertValid(validators.DecisionAnswer, value, 'decision answer');
export const parseDecisionShown = (value: unknown) =>
  assertValid(validators.DecisionShown, value, 'decision on screen');
export const parseDecisionReport = (value: unknown) =>
  assertValid(validators.DecisionReport, value, 'decision report');
export const parseDocumentPut = (value: unknown) =>
  assertValid(validators.DocumentPut, value, 'document');
export const parseDocumentFinish = (value: unknown) =>
  assertValid(validators.DocumentFinish, value, 'document finish');
export const parseDocumentRead = (value: unknown) =>
  assertValid(validators.DocumentRead, value, 'document lookup');
export const parseDecisionRead = (value: unknown) =>
  assertValid(validators.DecisionRead, value, 'decision lookup');
export const parseRecipientList = (value: unknown) =>
  assertValid(validators.RecipientList, value, 'recipient list');
export const parseCanvasFile = (value: unknown) =>
  assertValid(validators.CanvasFile, value, 'canvas file');
export const parseArtifactRead = (value: unknown) =>
  assertValid(validators.McpArtifactRead, value, 'artifact lookup');

export const parseFileUpload = (value: unknown) =>
  assertValid(validators.FileUpload, value, 'file upload');
export const parseFileLookup = (value: unknown) =>
  assertValid(validators.FileLookup, value, 'file lookup');

export const parseInboxReadChange = (value: unknown) =>
  assertValid(validators.InboxReadChange, value, 'inbox read preference');
export const parseInboxSeenReport = (value: unknown) =>
  assertValid(validators.InboxSeenReport, value, 'seen inbox entries');

export const parseBrowserDiagnosticBatch = (value: unknown) =>
  assertValid(validators.BrowserDiagnosticBatch, value, 'browser diagnostic batch');
