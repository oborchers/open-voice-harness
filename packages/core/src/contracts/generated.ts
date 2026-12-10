/* Generated from schemas/runtime.json. Do not edit. */

/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SessionId".
 */
export type SessionId = string & {readonly __brand: "SessionId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TurnId".
 */
export type TurnId = string & {readonly __brand: "TurnId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ItemId".
 */
export type ItemId = string & {readonly __brand: "ItemId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallId".
 */
export type CallId = string & {readonly __brand: "CallId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskId".
 */
export type TaskId = string & {readonly __brand: "TaskId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentId".
 */
export type AgentId = string & {readonly __brand: "AgentId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageId".
 */
export type MessageId = string & {readonly __brand: "MessageId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttemptId".
 */
export type AttemptId = string & {readonly __brand: "AttemptId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RequestId".
 */
export type RequestId = string & {readonly __brand: "RequestId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "JsonValue".
 */
export type JsonValue =
  | (string | number | boolean | null)
  | JsonValue[]
  | {
      [k: string]: JsonValue;
    };
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Record".
 */
export type Record = Task | Message | Request | Call | Turn | Item | Attempt | Agent;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ProfileText".
 */
export type ProfileText = string & {readonly __profileBrand: unique symbol};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ExternalEnvelope".
 */
export type ExternalEnvelope = Readonly<ExternalInput> & {readonly __envelopeBrand: unique symbol};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InjectionMode".
 */
export type InjectionMode = "spoken" | "silent";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentStatus".
 */
export type AgentStatus = "accepted" | "cancel_requested" | "unknown";

export interface RuntimeContracts {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Session".
 */
export interface Session {
  id: SessionId;
  folder: string;
  state: "created" | "live" | "client_away" | "detached" | "ended";
  clientGen: number;
  providerGen: number;
  backendGen: number;
  playbackEpoch: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Task".
 */
export interface Task {
  id: TaskId;
  sessionId: SessionId;
  state:
    "accepted" | "running" | "waiting_input" | "cancel_requested" | "completed" | "failed" | "cancelled" | "unknown";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Message".
 */
export interface Message {
  id: MessageId;
  sessionId: SessionId;
  state: "queued" | "heard" | "context_accepted" | "answered" | "uncertain" | "superseded" | "withdrawn" | "expired";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Request".
 */
export interface Request {
  id: RequestId;
  sessionId: SessionId;
  state: "open" | "resolved" | "resolved_elsewhere" | "expired";
  data: JsonValue;
  kind: "permission" | "input";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Call".
 */
export interface Call {
  id: CallId;
  sessionId: SessionId;
  state: "requested" | "running" | "waiting_input" | "succeeded" | "failed" | "cancelled" | "denied" | "unknown";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Turn".
 */
export interface Turn {
  id: TurnId;
  sessionId: SessionId;
  state: "open" | "completed" | "interrupted";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Item".
 */
export interface Item {
  id: ItemId;
  sessionId: SessionId;
  state: "completed";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Attempt".
 */
export interface Attempt {
  id: AttemptId;
  sessionId: SessionId;
  state: "pending" | "heard" | "interrupted" | "uncertain";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Agent".
 */
export interface Agent {
  id: AgentId;
  sessionId: SessionId;
  state: "idle" | "running" | "unknown";
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Event".
 */
export interface Event {
  schemaVersion: 1;
  seq: number;
  time: string;
  type: string;
  sessionId: SessionId;
  source: string;
  refs: string[];
  clientGen: number;
  providerGen: number;
  data: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Snapshot".
 */
export interface Snapshot {
  session: Session;
  tasks: Task[];
  requests: Request[];
  messages: Message[];
  watermark: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConfigLayer".
 */
export interface ConfigLayer {
  config_version: 1;
  default_profile?: string;
  trusted_folders?: string[];
  state_path?: string;
  server?: {
    host?: string;
    port?: number;
    public_url?: string;
  };
  auth?: {
    mode?: "none" | "token";
    token_env?: string;
  };
  profile?: {
    adapter?: "fake";
    model?: string;
    voice?: string;
    prompt?: string;
    strings?: {
      [k: string]: string;
    };
    budget?: number;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EffectiveConfig".
 */
export interface EffectiveConfig {
  values: RuntimeConfig;
  origins: {
    [k: string]: string;
  };
  projectTrusted: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RuntimeConfig".
 */
export interface RuntimeConfig {
  config_version: 1;
  default_profile: string;
  trusted_folders: string[];
  state_path?: string;
  server: {
    host: string;
    port: number;
    public_url?: string;
  };
  auth: {
    mode: "none" | "token";
    token_env?: string;
  };
  profile: {
    adapter: "fake";
    model?: string;
    voice?: string;
    prompt?: string;
    strings: {
      [k: string]: string;
    };
    budget: number;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConnectionRequest".
 */
export interface ConnectionRequest {
  kind: "client" | "provider" | "backend" | "playback";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ExternalInput".
 */
export interface ExternalInput {
  source: string;
  kind: string;
  id: string;
  time: string;
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Error".
 */
export interface Error {
  error: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HistoryItem".
 */
export interface HistoryItem {
  role: "user" | "assistant";
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveCapabilities".
 */
export interface LiveCapabilities {
  duplex: "full" | "turn-based";
  toolMode: "none" | "client" | "responses" | "native";
  protocolRevision: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveConnect".
 */
export interface LiveConnect {
  instructions: ProfileText;
  history: HistoryItem[];
  providerGen: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentCapabilities".
 */
export interface AgentCapabilities {
  steer: boolean;
  cancel: boolean;
  permissions: boolean;
  inputRequests: boolean;
  recovery: "reattach" | "lost";
  protocolRevision: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSubmission".
 */
export interface AgentSubmission {
  agentId: AgentId;
  taskId: TaskId;
  sessionId: SessionId;
  prompt: ProfileText;
  idempotencyKey: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentAcceptance".
 */
export interface AgentAcceptance {
  state: "accepted";
  taskId: TaskId;
}
