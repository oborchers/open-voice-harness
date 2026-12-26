import type {
  LiveSettingOption,
  AdapterSettingValue,
  DetectorConfig,
  ExternalEnvelope,
  IdleConfig,
  JsonValue,
  LiveAdapterDescriptor,
  LiveCapabilities,
  LiveConnect,
  LiveEvent,
  ModelConfig,
  ProfileText,
  TaskText,
} from './generated';
import type { ModelProvider } from './model';
import type {
  Digest,
  LiveAdapter,
  LiveDelegationSelection,
  LiveSocketFactory,
  Scheduler,
  WebRtcProvider,
} from './ports';

// A rollover bridge needs time to reach the provider before its context threshold.
const defaultContextBridgeRatio = 0.85;
export function contextBridgeRatio(configured?: number): number {
  return Math.min(configured ?? defaultContextBridgeRatio, defaultContextBridgeRatio);
}

export type LiveTransport = LiveAdapterDescriptor['transports'][number];
export type LiveDetection = Pick<
  LiveConnect,
  | 'interruptionSource'
  | 'startSensitivity'
  | 'endSensitivity'
  | 'prefixPaddingMs'
  | 'silenceDurationMs'
>;

export type LiveConnectionConfig = Pick<LiveConnect, 'model' | 'voice' | 'options'>;

export interface LiveAdapterInput {
  settings: Readonly<Record<string, AdapterSettingValue>>;
  explicitSettings: Readonly<Record<string, AdapterSettingValue>>;
  options?: LiveConnect['options'];
  hasPrompt: boolean;
  idle?: IdleConfig | undefined;
  renewalMinSeconds?: number | undefined;
  localDetector?: DetectorConfig | undefined;
}

export interface ResolvedLive {
  /** Internal provider-owned guidance for definitive connection rejection. */
  rejectionMessage?: string;
  maxSessionSeconds?: number;
  maxCostUsd?: number;
  billing?: {
    adapter: string;
    priceVersion?: string;
    priceSource?: string;
    unit?: LiveAdapterDescriptor['usage']['unit'];
    usdPerMinute: number | null;
    /** Historical rate estimate for the exact configured model, when known. */
    usageUsdPerMinute?: number;
    usageEstimateKnown?: boolean;
    credentialed?: boolean;
  };
  transport: LiveTransport;
  interruptionSource: NonNullable<LiveDetection['interruptionSource']>;
  localDetector: DetectorConfig;
  detection: LiveDetection;
  connection: LiveConnectionConfig;
  delegationSelection?: LiveDelegationSelection;
  /** The selected voice endpoint, model and transport support in-call delegation updates. */
  delegationUpdate?: true;
  /** Credential used by the adapter’s own reasoning requests during a call. */
  delegationCredentialSlot?: string;
  textModel?: { config: ModelConfig; credentialSlot: string; sharesDelegation?: true };
  capabilities: LiveCapabilities;
  offerTools: boolean;
  hostedTools: readonly string[];
  needsDispatcher: boolean;
  canonicalTools?: boolean;
  readOnlyTools?: boolean;
  summary: boolean;
  recording?: {
    maxAgeMs: number;
    configuration(input: LiveConnect): { inherited: object; overrides: string[] };
  };
}

export interface ClientDispatcherPorts {
  model: ModelProvider;
  instructions: ProfileText;
  task: TaskText;
  envelope(text: string): ExternalEnvelope;
  validate(name: string, input: JsonValue): boolean;
  now(): number;
  strings: { clarify: string; progress: string; workingFolder?: string; folderChoices?: string };
}

export type LiveSecret = () => string | Promise<string>;
export type SlotResolver = (slot: string) => LiveSecret;

export interface LiveAuthorization {
  header: string;
  prefix?: string;
  secret: LiveSecret;
}

export interface LiveSocketOptions {
  url: string;
  authorization: LiveAuthorization;
  closeGraceMs?: number;
}

export interface LiveHttpRequest {
  url: string;
  authorization: LiveAuthorization;
  body: object;
  signal?: AbortSignal;
  authorized?(): void;
}

export interface DelegatedUsage {
  usd?: number;
  estimated?: true;
  providerGen: number;
  id: string;
  final?: true;
  source: 'reasoning' | 'tool';
  model?: string;
  time?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /** A provider response confirms the preceding delegation, if reported. */
  delegationId?: string;
}

/** Accounting receipts from a fenced provider connection never reenter its live event stream. */
export type VoiceUsageObserver = (event: Extract<LiveEvent, { type: 'usage' }>) => void;

/** A provider's voices by language. Undefined stands for a list that is not there. */
export interface ProviderVoices {
  /** What is kept, without waiting for the provider. An old or missing list is read for later. */
  known(this: void, language: string): Promise<readonly ProviderVoice[] | undefined>;
  /** Waits briefly for a list that is not kept. `fresh` reads it again. */
  read(
    this: void,
    language: string,
    fresh?: boolean,
  ): Promise<readonly ProviderVoice[] | undefined>;
}
export type ProviderVoice = LiveSettingOption & { context?: string };

export interface LiveAdapterPorts {
  scheduler: Scheduler;
  digest: Digest;
  secret: SlotResolver;
  socket(options: LiveSocketOptions): LiveSocketFactory;
  http(
    request: LiveHttpRequest,
  ): Promise<{ status: number; json(): Promise<unknown>; text?(): Promise<string> }>;
  webRtc?: WebRtcProvider;
  /** The provider's own voice list, where it has one. */
  voices?: ProviderVoices | undefined;
  dispatcher?: ClientDispatcherPorts;
  delegatedUsage?(this: void, event: DelegatedUsage): void;
  lateVoiceUsage?: VoiceUsageObserver;
}

export interface LiveModelCatalogPorts {
  secret: SlotResolver;
  get(url: string, authorization: LiveAuthorization): Promise<unknown>;
}

export interface LiveSetupDefaults {
  keyUrl: string;
  costNote: string;
  language?: string;
  prompt?: string;
  settings: Readonly<Record<string, AdapterSettingValue>>;
  invalidKey?: (body: unknown) => boolean;
}

export interface LiveModelMetadata {
  pricing?: { usdPerMinute: number; version: string; source?: string };
  rejectionMessage?: string;
  unlistedMessage?: string;
  /** Used only when creating an unconfigured profile after a successful catalog read. */
  initialFallback?: { model: string; warning: string };
}

export interface LiveAdapterDefinition<C> {
  descriptor: LiveAdapterDescriptor;
  setup?: LiveSetupDefaults;
  modelMetadata?(model: string): LiveModelMetadata;
  listModels?(ports: LiveModelCatalogPorts): Promise<string[]>;
  validateOptions?(options: LiveAdapterInput['options']): void;
  validate(raw: LiveAdapterInput): C;
  resolve(config: C): ResolvedLive;
  create(config: C, ports: LiveAdapterPorts): LiveAdapter;
  close?(): void;
}

export interface SelectedLive {
  descriptor: LiveAdapterDescriptor;
  resolved: ResolvedLive;
  create(ports: LiveAdapterPorts): LiveAdapter;
}

export interface RegisteredLiveAdapter {
  descriptor: LiveAdapterDescriptor;
  setup?: LiveSetupDefaults;
  modelMetadata?(model: string): LiveModelMetadata;
  listModels?(ports: LiveModelCatalogPorts): Promise<string[]>;
  validateOptions?(options: LiveAdapterInput['options']): void;
  select(raw: LiveAdapterInput): SelectedLive;
  close?(): void;
}

/** Credentials, configuration or a protocol handshake were definitively rejected. */
export class LiveConnectionRejected extends Error {}

/** Only definitive request, credential and endpoint failures stop live recovery. */
export function liveHttpRejected(status: number): boolean {
  return [400, 401, 403, 404, 422].includes(status);
}

/**
 * SDP answer of the offline test adapter, which has no media peer. The browser connects no media
 * for it and keeps the call silent.
 */
export const offlineSdpAnswer = 'v=0\r\ns=ovh-offline\r\n';
