import type {
  DetectorConfig,
  ExternalEnvelope,
  IdleConfig,
  JsonValue,
  LiveAdapterDescriptor,
  LiveCapabilities,
  LiveConnect,
  ProfileText,
  TaskText,
} from './generated';
import type { ModelProvider } from './model';
import type { Digest, LiveAdapter, LiveSocketFactory, Scheduler, WebRtcProvider } from './ports';

export type LiveTransport = LiveAdapterDescriptor['transports'][number];
export type LiveDetection = Pick<
  LiveConnect,
  | 'interruptionSource'
  | 'startSensitivity'
  | 'endSensitivity'
  | 'prefixPaddingMs'
  | 'silenceDurationMs'
>;

export type LiveConnectionConfig = Pick<
  LiveConnect,
  'model' | 'voice' | 'backendModel' | 'delegation' | 'confirmationTimeoutSeconds'
>;

export interface LiveAdapterInput {
  transport?: string | undefined;
  connection: LiveConnectionConfig;
  hasPrompt: boolean;
  contextLimit?: number | undefined;
  idle?: IdleConfig | undefined;
  renewalMinSeconds?: number | undefined;
  localDetector?: DetectorConfig | undefined;
  detection: LiveDetection;
}

export interface ResolvedLive {
  transport: LiveTransport;
  interruptionSource: NonNullable<LiveDetection['interruptionSource']>;
  localDetector: DetectorConfig;
  detection: LiveDetection;
  connection: LiveConnectionConfig;
  capabilities: LiveCapabilities;
  offerTools: boolean;
  hostedTools: readonly string[];
  needsDispatcher: boolean;
  summary: boolean;
}

export interface ClientDispatcherPorts {
  model: ModelProvider;
  instructions: ProfileText;
  task: TaskText;
  envelope(text: string): ExternalEnvelope;
  validate(name: string, input: JsonValue): boolean;
  now(): number;
  strings: { clarify: string; progress: string };
}

export type LiveSecret = () => string | Promise<string>;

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
  timeoutMs: number;
}

export interface LiveAdapterPorts {
  scheduler: Scheduler;
  digest: Digest;
  secret(slot: string): LiveSecret;
  socket(options: LiveSocketOptions): LiveSocketFactory;
  http(request: LiveHttpRequest): Promise<{ status: number; json(): Promise<unknown> }>;
  webRtc?: WebRtcProvider;
  dispatcher?: ClientDispatcherPorts;
}

export interface LiveAdapterDefinition<C> {
  descriptor: LiveAdapterDescriptor;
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
  select(raw: LiveAdapterInput): SelectedLive;
  close?(): void;
}
