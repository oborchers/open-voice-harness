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
  if (config.profile?.dispatcher_model !== undefined && config.profile.backend_model !== undefined)
    throw new Error(
      'Set only profile.dispatcher_model or its alias profile.backend_model, not both',
    );
  for (const agent of Object.values(config.profile?.agents ?? {})) {
    if (agent.harness_model !== undefined && !['acp', 'codex-acp'].includes(agent.backend))
      throw new Error('harness_model requires an ACP backend (acp or codex-acp)');
  }
  return config;
}
export const parseConfig = (value: unknown): ConfigLayer =>
  validateHarnessModels(assertValid(validators.ConfigLayer, value, 'configuration'));
export const parseConnection = (value: unknown): ConnectionRequest =>
  assertValid(validators.ConnectionRequest, value, 'connection request');
export const parseEvent = (value: unknown): Event => assertValid(validators.Event, value, 'event');
export const parseSession = (value: unknown): Session =>
  assertValid(validators.Session, value, 'session');
export const parseRecord = (value: unknown): Record =>
  assertValid(validators.Record, value, 'record');
export const parseExternal = (value: unknown): ExternalInput =>
  assertValid(validators.ExternalInput, value, 'external input');

export const parseRuntimeConfig = (value: unknown): RuntimeConfig =>
  validateClientMode(
    validateHarnessModels(assertValid(validators.RuntimeConfig, value, 'effective configuration')),
  );
function validateClientMode(config: RuntimeConfig): RuntimeConfig {
  const profile = config.profile;
  if (profile.delegation !== 'responses')
    throw new Error(
      'Use profile.live.delegation for experimental client mode; cascade remains reserved',
    );
  if (profile.live?.delegation === 'client' && !profile.live.dispatcher)
    throw new Error('Experimental client delegation requires live.dispatcher');
  return config;
}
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
export const parseAsk = (value: unknown) => assertValid(validators.AskInput, value, 'question');
export const parseMessageData = (value: unknown) =>
  assertValid(validators.MessageData, value, 'message data');
export const parseAttemptData = (value: unknown) =>
  assertValid(validators.AttemptData, value, 'attempt data');
export const parseMessageLookup = (value: unknown) =>
  assertValid(validators.MessageLookup, value, 'message lookup');

export const parseConversationSummary = (value: unknown) =>
  assertValid(validators.ConversationSummary, value, 'conversation summary');
export const parseSummaryResult = (value: unknown) =>
  assertValid(validators.SummaryResult, value, 'summary result');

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

export const parseLiveSettingsInput = (value: unknown): import('./contracts').LiveSettingsInput =>
  assertValid(validators.LiveSettingsInput, value, 'Live settings');

export const parseEarconSettingsInput = (
  value: unknown,
): import('./contracts').EarconSettingsInput =>
  assertValid(validators.EarconSettingsInput, value, 'sound settings');
