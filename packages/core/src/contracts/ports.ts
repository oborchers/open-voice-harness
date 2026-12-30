import type {
  AcpOutputEntry,
  ApprovalTarget,
  AgentId,
  SessionId,
  TaskId,
  JsonValue,
  ExternalEnvelope,
  LiveCapabilities,
  LiveConnect,
  LiveTool,
  InjectionMode,
  AgentCapabilities,
  TaskText,
  AgentSubmission,
  AgentWorkingFolder,
  AgentAcceptance,
  AgentStatus,
  AgentLaunch,
  AgentResult,
  AgentEvent,
  RequestAnswer,
  PendingInput,
  LiveEvent,
  LiveSelectionStatus,
  ProfileText,
  ProviderCloseReason,
} from './generated';

export type AgentFolderResolution = AgentWorkingFolder & { sessionCwd?: string };
export type AgentFolderResolver = (selection?: string) => AgentFolderResolution;

export type ApprovalTargetResolver = (
  details: { [key: string]: JsonValue },
  workingFolder: string,
) => ApprovalTarget | undefined;

export interface Statement {
  run(...values: (string | number | null)[]): void;
  get(...values: (string | number | null)[]): unknown;
  all(...values: (string | number | null)[]): unknown[];
}
export interface DatabasePort {
  exec(sql: string): void;
  query(sql: string): Statement;
  transaction<T>(work: () => T): T;
  close(): void;
}
export interface Clock {
  now(): string;
}
export interface Identity {
  next(prefix: string): string;
}
export interface Digest {
  hash(text: string): string;
}

export type LiveDelegationSelection = Pick<LiveSelectionStatus, 'model' | 'reasoningEffort'>;
export type LiveToolUpdate = 'current-call' | 'sent' | 'next-call';

export interface LiveAdapter {
  readonly capabilities: LiveCapabilities;
  readonly immediateWork?: boolean;
  /** A delegated backend works for the voice model, without a journaled call to show for it. */
  /** Undefined for a model without delegated work, which reports no end of a request. */
  readonly delegatedWork?: boolean | undefined;
  connect(input: LiveConnect, recording?: LiveRecording): void;
  /** Deferred sends check admit immediately before sending. */
  inject(
    envelope: ExternalEnvelope | ProfileText,
    mode: InjectionMode,
    admit?: () => boolean,
  ): boolean | void;
  /** Best-effort spoken status while an existing tool is still pending. */
  toolProgress?(text: ProfileText): void;
  /**
   * Submit user text to the open channel. Success means acceptance by the transport. `context` is
   * what the server knows about this message, such as when it was typed.
   */
  sendText?(input: ExternalEnvelope, reply?: ProfileText, context?: ProfileText): boolean;
  /** Add an already displayed own answer. A reply instruction explicitly requests speech. */
  appendAssistant?(
    input: ExternalEnvelope | undefined,
    answer: ExternalEnvelope,
    reply?: ProfileText,
  ): boolean;
  subscribe(listener: (event: LiveEvent) => void): () => void;
  submitToolResult(callId: string, envelope: ExternalEnvelope, providerGen?: number): void;
  /**
   * What the caller asked to pass on is accepted and the request is finished. An adapter whose
   * model cannot tell has it confirm that once.
   */
  confirmHandoff?(): void;
  cancelResponse(): void;
  /** Confirmed local speech boundaries, used only when the adapter selects local detection. */
  activity?(speaking: boolean): void;
  /** Best-effort behavioral correction, never cancellation or playback proof. */
  steer?(
    instruction: ProfileText,
    context?: { interruptionId: string; responseId: string | null },
  ): boolean;
  power?(state: string): boolean;
  /** Replaces declarations without starting a turn or reconnecting. */
  updateTools?(tools: LiveTool[], rejected: () => void): LiveToolUpdate | Promise<LiveToolUpdate>;
  /** Last accepted reasoning model, or null when the provider rejected backend validation. */
  delegationModel?(): string | null | undefined;
  updateDelegation?(
    selection: LiveDelegationSelection,
    changeId: string,
    report: (status: LiveSelectionStatus) => void,
  ): Promise<LiveSelectionStatus['status']>;
  negotiate(offer: string, answerReady?: (sdp: string) => void): Promise<string>;
  /** A message of the provider's data channel, passed on by the page that carries the media. */
  providerEvent?(connection: number, data: string, more: boolean): void;
  /** The caller has heard the ready tone, so a first spoken line is not cut off. */
  readyToneEnded?(): void;
  close(reason?: ProviderCloseReason): void;
}
/** Server-owned checkpoint. Provider session identifiers stay off the browser channel. */
export interface LiveRecording {
  source?: { id: string; context: ExternalEnvelope; contextTokens: number };
  started(id: string, forked: boolean, admitted?: LiveRecordingHistory): void;
  unavailable?(): void;
  acknowledged(id: string): void;
  finished(confirmed: boolean, contextTokens: number): void;
}
/** Characters retained from the end of each startup history item. */
export interface LiveRecordingHistory {
  suffixLengths: number[];
  agentResults: boolean;
}
export interface LiveSocket {
  send(data: string): boolean;
  close(): void;
}
export interface LiveSocketEvents {
  open(): void;
  message(data: string): void;
  closed(code?: number): void;
  error(failure?: 'rejected', detail?: { status?: number; message: string }): void;
}
export interface LiveSocketFactory {
  open(events: LiveSocketEvents): LiveSocket;
}
/** Trusted server creates WebRTC media; the browser receives only the SDP answer. */
export interface WebRtcProvider {
  create(
    session: object,
    offer: string,
    signal?: AbortSignal,
    authorized?: () => void,
  ): Promise<WebRtcSession>;
  fork?(
    source: string,
    session: object,
    offer: string,
    signal?: AbortSignal,
    authorized?: () => void,
  ): Promise<WebRtcSession>;
}
export interface WebRtcSession {
  id?: string;
  recordingEnabled?: boolean;
  answer: string;
  attach(events: LiveSocketEvents, signal?: AbortSignal): Promise<LiveSocket>;
  close(finalized?: (data: string) => void): Promise<void>;
  expiresAt?: number;
}
export interface ClientLink {
  readonly localBrowser?: boolean;
  readonly caller?: string;
  readonly userAgent?: string;
  send(data: string): boolean;
  close(): void;
}
export interface ClientLease {
  readonly current: ClientLink | undefined;
  attach(link: ClientLink): void;
  detach(link: ClientLink): boolean;
}
export interface AudioRelay {
  revoke(link: ClientLink): void;
  attach(link: ClientLink): void;
  detach(link: ClientLink): void;
  receive(link: ClientLink, data: string | Uint8Array): void;
  close(): void;
}
export interface Scheduler {
  random?(): number;
  after(milliseconds: number, work: () => void): () => void;
}
export interface AgentBackend {
  readonly backendGen: number;
  readonly capabilities: AgentCapabilities;
  listAgents(): AgentId[];
  startAgent(input: AgentLaunch): Promise<void>;
  attach(agentId: AgentId, reference: string): Promise<void>;
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /** Whether this task takes added text, where only the running agent can tell. */
  steerable?(taskId: TaskId): boolean;
  /**
   * Resolves when the agent took the text into the running task. An InputError means that it
   * certainly did not. Any other failure leaves the outcome unknown.
   */
  steer(taskId: TaskId, prompt: TaskText): Promise<void>;
  result(taskId: TaskId): AgentResult | Promise<AgentResult>;
  answerRequest(answer: RequestAnswer): Promise<void>;
  /** Capture local context at acceptance, before connection or admission can defer submission. */
  prepareSubmission?(): AgentBackend['submit'];
  submit(input: AgentSubmission): AgentAcceptance | Promise<AgentAcceptance>;
  status(taskId: TaskId): AgentStatus | Promise<AgentStatus>;
  cancel(taskId: TaskId): 'requested' | Promise<'requested'>;
  close(): void;
}
export interface ToolInvoker {
  invoke(name: string, input: JsonValue): ExternalEnvelope;
}

/** JSON lines only. Runtime owns processes, environment and stream I/O. */
export interface AgentChannel {
  /** Resolves only after the direct child has exited. Optional for in-memory transports. */
  readonly closed?: Promise<void>;
  send(line: string): void;
  close(): void;
}
export interface AgentChannelEvents {
  line(line: string): void;
  lost(): void;
  /** Whether the caller has given up since it asked, so that no process needs to start. */
  abandoned?(): boolean;
}
export interface AgentProcess {
  open(launch: AgentLaunch, events: AgentChannelEvents): Promise<AgentChannel>;
}
export interface AcpOutputWriter {
  write(entry: AcpOutputEntry): void;
  flush(): void;
}
export interface PendingInputPort {
  add(input: PendingInput, answer: (value: RequestAnswer) => Promise<void>): void;
}

/** Durable state remains in tasks/requests. This port signals readiness, not delivery. */
export interface AttentionSignal {
  take?: AttentionDelivery['take'];
  settle?: AttentionDelivery['settle'];
  ready(priority: 'now' | 'pause' | 'silent'): void;
  snapshot(): { count: number; summary: string };
  subscribe(listener: (priority: 'now' | 'pause' | 'silent') => void): () => void;
}

export interface AttentionItem {
  attemptId: string;
  additionalAttemptIds?: string[];
  envelope: ExternalEnvelope;
  mode: InjectionMode;
  isCurrent?: () => boolean;
}
export interface AttentionDelivery {
  take(priority: 'now' | 'pause' | 'silent'): AttentionItem | undefined;
  settle(attemptId: string, receipt: import('./generated').DeliveryReceipt): void;
}

/** No tool execution or voice lifetime dependency. Only branded server material enters the model. */
export interface ConversationSummarizer {
  fits?(input: ExternalEnvelope): boolean;
  summarize(
    input: ExternalEnvelope,
    signal: AbortSignal,
  ): Promise<import('./generated').SummaryResult>;
}
/** Values cross this port only in server memory, never wire configuration or events. */
export interface SecretStore {
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<void>;
  remove?(name: string): Promise<void>;
}

export type AttachmentAvailability = NonNullable<
  | import('./generated').TranscriptAttachment['availability']
  | import('./generated').TranscriptAttachment['availabilityIssue']
>;

/** Local attachment storage is supplied by the platform and scoped to a conversation. */
export interface ConversationAttachments {
  readonly policy: import('./generated').AttachmentPolicy;
  upload(
    session: SessionId,
    input: import('./generated').AttachmentUpload,
  ): import('./generated').ConversationAttachment;
  metadata(
    session: SessionId,
    id: import('./generated').AttachmentId,
  ): import('./generated').ConversationAttachment;
  download(
    session: SessionId,
    id: import('./generated').AttachmentId,
  ):
    | { attachment: import('./generated').ConversationAttachment; bytes: Uint8Array }
    | { status: 'missing' | 'forbidden' };
  availability(session: SessionId, id: import('./generated').AttachmentId): AttachmentAvailability;
  /** Whether the conversation has any file. */
  holds(session: SessionId): boolean;
  /** Reads the text of a PDF or HTML upload once. It never rejects the upload. */
  extract(session: SessionId, id: import('./generated').AttachmentId): Promise<void>;
  text(session: SessionId, id: import('./generated').AttachmentId): string | undefined;
  source(
    session: SessionId,
    id: import('./generated').AttachmentId,
  ): { attachment: import('./generated').ConversationAttachment; data: string; location: string };
  remove(session: SessionId): void;
}
