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
 * via the `definition` "ConversationId".
 */
export type ConversationId = string & {readonly __brand: "ConversationId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentRejectionCode".
 */
export type AgentRejectionCode =
  | "queue_capacity"
  | "start_timeout"
  | "session_load_unavailable"
  | "session_load_failed"
  | "session_expired"
  | "session_settings_unavailable"
  | "session_settings_failed";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Record".
 */
export type Record = Task | Message | Request | Call | Turn | Item | Attempt | Agent;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TypedMessageId".
 */
export type TypedMessageId = string & {readonly __brand: "TypedMessageId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttachmentId".
 */
export type AttachmentId = string & {readonly __brand: "AttachmentId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterName".
 */
export type AdapterName = string;
/**
 * @minItems 1
 * @maxItems 64
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptDecisionQuestions".
 */
export type GptDecisionQuestions = [
  {
    type: "choice" | "predicate" | "score";
    name?: string;
    instructions: string | [JsonValue, ...JsonValue[]];
    /**
     * @minItems 2
     * @maxItems 255
     */
    choices?: [
      {
        value: boolean | string;
        description?: string;
      },
      {
        value: boolean | string;
        description?: string;
      },
      ...{
        value: boolean | string;
        description?: string;
      }[]
    ];
    /**
     * @minItems 2
     * @maxItems 10
     */
    levels?:
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ];
  },
  ...{
    type: "choice" | "predicate" | "score";
    name?: string;
    instructions: string | [JsonValue, ...JsonValue[]];
    /**
     * @minItems 2
     * @maxItems 255
     */
    choices?: [
      {
        value: boolean | string;
        description?: string;
      },
      {
        value: boolean | string;
        description?: string;
      },
      ...{
        value: boolean | string;
        description?: string;
      }[]
    ];
    /**
     * @minItems 2
     * @maxItems 10
     */
    levels?:
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ]
      | [
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          },
          {
            label: string;
            description?: string;
          }
        ];
  }[]
];
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterSettingValue".
 */
export type AdapterSettingValue = string | number | boolean;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EffectGuarantee".
 */
export type EffectGuarantee = "gated" | "observed" | "opaque";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentLiteral".
 */
export type AgentLiteral = string;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSessionValue".
 */
export type AgentSessionValue = AgentLiteral | number | boolean | null | AgentSessionValue[] | AgentSessionMetadata;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalMode".
 */
export type ApprovalMode = "ask" | "auto";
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
 * via the `definition` "GptAudioFormat".
 */
export type GptAudioFormat = "pcm24" | "pcm16" | "pcmu" | "pcma";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskText".
 */
export type TaskText = string & {readonly __taskBrand: unique symbol};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentStatus".
 */
export type AgentStatus =
  | "queued"
  | "accepted"
  | "starting"
  | "running"
  | "waiting_input"
  | "cancel_requested"
  | "completed"
  | "failed"
  | "cancelled"
  | "unknown";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioControl".
 */
export type AudioControl =
  | {
      type: "hello";
      version: 1;
      resumeToken?: string;
      lastPlayed?: {
        segment: number;
        samplePosition: number;
      };
      newStart?: boolean;
      /**
       * @maxItems 16
       */
      capabilities?:
        | []
        | [string]
        | [string, string]
        | [string, string, string]
        | [string, string, string, string]
        | [string, string, string, string, string]
        | [string, string, string, string, string, string]
        | [string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string, string, string, string]
        | [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string
          ]
        | [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string
          ]
        | [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string
          ];
    }
  | {
      type: "clear";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      rendered: number;
      discarded: number;
      reason: "speech" | "manual" | "device";
    }
  | {
      type: "receipt";
      progress: PlaybackProgress;
    }
  | {
      type: "interruption_released";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
    }
  | {
      type: "activity";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      speaking: boolean;
      probability: number;
      time: number;
    }
  | {
      type: "finish";
    }
  | {
      type: "diagnostic";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      time: number;
      renderFrame?: number;
      requestedFrame?: number;
      flushFrame?: number;
      quantumFrames?: number;
      sampleRate?: number;
      queueSamples?: number;
      targetMs?: number;
      underruns?: number;
      rebufferings?: number;
      backlogFaults?: number;
      captureRate?: number;
      channels?: number;
      baseLatencyMs?: number;
      outputLatencyMs?: number;
      audioState?: "running" | "suspended" | "interrupted" | "closed";
      echoCancellation?: boolean;
      noiseSuppression?: boolean;
      autoGainControl?: boolean;
      sourceSegment?: number;
      sourcePosition?: number;
      sourceSamples?: number;
      wakePrefixSamples?: number;
      wakeToRenderMs?: number;
      microphoneState?: "on" | "off" | "paused";
      deviceChangeReason?: "devicechange" | "track_ended" | "context_resumed";
      previousDevice?: "audioinput" | "none";
      nextDevice?: "audioinput";
      microphoneReason?: string;
      /**
       * Continuous received sound suppressed after local speech end, in milliseconds. Resets on silence, new speech or release.
       */
      rtcMutedOutputMs?: number;
      rtcJitterMs?: number;
      rtcConcealedSamples?: number;
      rtcConcealmentEvents?: number;
      rtcPacketsLost?: number;
      rtcCodec?: string;
      /**
       * Ducking suspicion began or ended. Emitted only on transitions.
       */
      ducking?: boolean;
      /**
       * Silero probability at the ducking transition.
       */
      duckProbability?: number;
      duckingDevices?: "everywhere" | "same_group" | "nowhere";
      duckingAllowed?: boolean;
      duckingDeviceReason?: "same_group" | "different_group" | "unknown";
    }
  | {
      type: "power";
      state: string;
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
    }
  | {
      type: "webrtc_failed";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
    }
  | {
      type: "webrtc_offer";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      sdp: string;
    }
  | {
      type: "media_output";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      playing: boolean;
      time: number;
    }
  | {
      type: "webrtc_stats";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      time: number;
      rttMs?: number;
      jitterBufferMs?: number;
      concealmentRatio?: number;
      firstAudioMs?: number;
      jitterBufferTargetMs?: number;
      packetLossRatio?: number;
      jitterMs?: number;
      receiveBitrate?: number;
      sendBitrate?: number;
      iceConnectedMs?: number;
      intervalMs?: number;
      erlDb?: number;
      erleDb?: number;
      opus?: boolean;
      fec?: boolean;
      red?: boolean;
      transportCc?: boolean;
      /**
       * Receiver target read back after a supported jitterBufferTarget assignment. Not measured buffer delay.
       */
      jitterBufferRequestedMs?: number;
    };
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveEvent".
 */
export type LiveEvent =
  | {
      type: "contextOmitted";
      providerGen: number;
      id: string;
      omitted: number;
    }
  | {
      type: "ready";
      providerGen: number;
      expiresAt?: number;
    }
  | {
      type: "audio";
      providerGen: number;
      segment: number;
      position: number;
      audio: string;
      attribution: "unknown";
    }
  | {
      type: "transcript";
      providerGen: number;
      role: "user" | "assistant";
      text: string;
      providerEventId?: string;
      responseId?: string;
    }
  | {
      type: "injectAck";
      providerGen: number;
      id: string;
      mode: InjectionMode;
    }
  | {
      type: "toolRequested";
      providerGen: number;
      callId: string;
      /**
       * Number of calls announced together for this response.
       */
      batchSize?: number;
      callScope: string;
      responseId: string;
      name: string;
      arguments: string;
    }
  | {
      type: "toolCancelled";
      providerGen: number;
      callId: string;
    }
  | {
      type: "injectSent";
      providerGen: number;
      ids: string[];
      mode: InjectionMode;
    }
  | {
      type: "usage";
      providerGen: number;
      reporting: "delta" | "cumulative";
      seconds?: number;
      tokens?: LiveUsageTokens;
      estimatedUsd?: number;
      priceVersion?: string;
      estimate: boolean;
      contextUsageRatio?: number;
      final?: true;
    }
  | {
      type: "closed";
      providerGen: number;
      reason: string;
      expiresAt?: number;
    }
  | {
      type: "error";
      providerGen: number;
      code: string;
      message: string;
    }
  | {
      type: "outputStarted" | "outputEnded" | "userActivity" | "rollover" | "paused" | "resumed";
      providerGen: number;
      observation: "observed" | "estimated" | "unknown";
    }
  | {
      type: "hostedToolResult";
      providerGen: number;
      id: string;
      name: string;
      text: string;
    }
  | {
      type: "deliveryEvidence";
      providerGen: number;
      attemptId: string;
      evidence: DeliveryEvidence;
    }
  | {
      type: "rtc.offer_requested" | "rtc.close_requested" | "rtc.disconnected";
      providerGen: number;
    }
  | {
      type: "steerResult";
      providerGen: number;
      interruptionId: string | null;
      responseId: string | null;
      eventId: string;
      instruction: string;
      bytes: number;
      transportResult: "accepted" | "rejected" | "unavailable";
      providerAcceptance: "unknown";
    }
  | {
      type: "outputInterrupted";
      providerGen: number;
      observation: "observed";
    }
  | {
      type: "sessionLimit";
      providerGen: number;
      reason: "time_limit" | "cost_limit";
    }
  | {
      type: "outputTurn";
      providerGen: number;
      responseId: string;
      startPosition: number;
      endPosition: number;
      interrupted: boolean;
    };
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalScope".
 */
export type ApprovalScope = "once" | "task" | "session";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessagePriority".
 */
export type MessagePriority = "now" | "pause" | "silent";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ProviderCloseReason".
 */
export type ProviderCloseReason =
  | "user_ended"
  | "idle_policy"
  | "time_limit"
  | "error"
  | "renewal"
  | "client_away"
  | "shutdown"
  | "client_replaced"
  | "silence_timeout"
  | "cost_limit";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EarconChoice".
 */
export type EarconChoice = "stock" | "profile" | "off";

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
  conversationId: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Task".
 */
export interface Task {
  id: TaskId;
  sessionId: SessionId;
  state:
    | "queued"
    | "accepted"
    | "starting"
    | "running"
    | "waiting_input"
    | "cancel_requested"
    | "completed"
    | "failed"
    | "cancelled"
    | "unknown";
  data: TaskData;
  conversationId: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskData".
 */
export interface TaskData {
  agent: string;
  title: string;
  finishedAt?: string;
  rejectionCode?: AgentRejectionCode;
  [k: string]: JsonValue | string | AgentRejectionCode | undefined;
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
  state: "pending" | "heard" | "interrupted" | "uncertain" | "context_accepted";
  data: AttemptData;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttemptData".
 */
export interface AttemptData {
  messageId: MessageId;
  callGen: number;
  clientGen: number;
  providerGen: number;
  playbackEpoch: number;
  createdAt: string;
  evidence?: DeliveryEvidence;
  transportAccepted?: boolean;
  accepted?: boolean;
  interruptionReason?: "speech" | "manual";
  progress?: PlaybackProgress;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DeliveryEvidence".
 */
export interface DeliveryEvidence {
  accepted: boolean;
  attribution: "unknown" | "estimated" | "observed";
  endConfirmed: boolean;
  deviceKnown: boolean;
  uninterrupted: boolean;
  segment: number;
  start: number;
  end: number;
  rendered: number;
}
/**
 * received/rendered/discarded/missing count source samples at 24000 Hz. concealed counts render samples at renderSampleRate. Evidence never establishes human perception.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "PlaybackProgress".
 */
export interface PlaybackProgress {
  clientGen: number;
  providerGen: number;
  playbackEpoch: number;
  segment: number;
  received: number;
  rendered: number;
  discarded: number;
  /**
   * Subset of discarded source samples removed by quiet backlog trimming.
   */
  quietTrimmed?: number;
  missing: number;
  concealed: number;
  state: "running" | "suspended" | "interrupted" | "closed";
  status: "uncertain" | "interrupted";
  renderSampleRate?: number;
  evidence?: {
    attribution: "unknown" | "estimated" | "observed";
    endConfirmed: boolean;
    deviceKnown: boolean;
    uninterrupted: boolean;
  };
  samplePosition?: number;
  positionConfidence?: "exact" | "estimated";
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
  typed?: TypedMessage[];
  watermark: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TypedMessage".
 */
export interface TypedMessage {
  id: TypedMessageId;
  conversationId: ConversationId;
  input: TypedMessageInput;
  /**
   * Sent awaits the provider's context acknowledgement. Delivered means the Live input was accepted and does not guarantee a reply. Completed means the text model returned an answer.
   */
  state: "queued" | "running" | "sent" | "delivered" | "completed" | "interrupted" | "failed";
  error?: string;
  response?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TypedMessageInput".
 */
export interface TypedMessageInput {
  text: string;
  /**
   * @maxItems 20
   */
  attachments?:
    | []
    | [AttachmentId]
    | [AttachmentId, AttachmentId]
    | [AttachmentId, AttachmentId, AttachmentId]
    | [AttachmentId, AttachmentId, AttachmentId, AttachmentId]
    | [AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId]
    | [AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId]
    | [AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId]
    | [AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId, AttachmentId]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ]
    | [
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId,
        AttachmentId
      ];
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
    /**
     * Use a shared loopback listener or a separate local API port. Defaults to local for an external origin or non-loopback bind.
     */
    api_scope?: "loopback" | "local";
    /**
     * Loopback API listener port in local scope. Zero selects an available port.
     */
    api_port?: number;
  };
  auth?: {
    mode?: "none" | "token" | "oidc";
    token_env?: string;
    oidc?: OidcConfig;
    remote_oauth?: RemoteOAuthConfig;
  };
  profile?: {
    prompt?: string;
    strings?: {
      [k: string]: string;
    };
    budget?: number;
    backend_prompt?: string;
    detector?: DetectorConfig;
    player?: PlayerConfig;
    earcons?: boolean;
    earcon_assets?: {
      [k: string]: string;
    };
    live?: LiveProfile;
    recovery?: RecoveryConfig;
    tools?: {
      enabled?: string[];
      files?: {
        root?: string;
      };
      timeout_ms?: number;
      output_bytes?: number;
      search_backend?: string;
      http?: HttpTool[];
      http_directory?: string;
      http_secret_origins?: {
        [k: string]: string[];
      };
      http_private_origins?: string[];
      http_timeout_ms?: number;
      http_page_chars?: number;
      http_response_bytes?: number;
      http_storage_bytes?: number;
      http_max_redirects?: number;
      http_redirect_origins?: string[];
      http_result_ttl_ms?: number;
      search?: SearchConfig;
      web_fetch?: WebFetchConfig;
    };
    skills?: string[];
    mcp_servers?: string[];
    sources?: SourceConfig;
    language?: string;
    idle?: IdleConfig;
    agents?: {
      [k: string]: AgentProfile;
    };
    summary?: SummaryConfig;
    report?: ReportConfig;
    minimum_effect_guarantee?: EffectGuarantee;
    credentials?: {
      [k: string]: SecretReference;
    };
    secret_store?: string;
    base_url?: string;
    /**
     * Maximum direct ACP child processes across this runtime, including starting and exiting children. Defaults to four. Zero disables the runtime limit.
     */
    agent_process_limit?: number;
    /**
     * Additional trusted CLIs with literal subcommands for scoped execute approvals. Unsafe forwarding subcommands remain single-use.
     */
    approval_programs?: string[];
    /**
     * Maximum events replayed after a browser reconnect. Defaults to 10000.
     */
    event_replay_limit?: number;
    approvals?: ApprovalSettings;
    agent_jobs?: {
      agents?: string[];
      require_idle_voice?: boolean;
    };
    attachments?: AttachmentPolicy;
    dispatcher?: ModelConfig;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "OidcConfig".
 */
export interface OidcConfig {
  issuer: string;
  client_id: string;
  client_secret_env?: string;
  /**
   * @minItems 1
   */
  allowed_users: [
    {
      claim: string;
      value: string;
    },
    ...{
      claim: string;
      value: string;
    }[]
  ];
  session_seconds?: number;
  max_session_seconds?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RemoteOAuthConfig".
 */
export interface RemoteOAuthConfig {
  /**
   * Enable OAuth access to the public agent API and MCP. Defaults to false.
   */
  enabled?: boolean;
  /**
   * Allowed HTTPS callback URLs and native HTTP loopback callback URLs.
   */
  redirect_uris?: string[];
  /**
   * Name of the environment variable containing the stable 32-byte base64url OAuth database key.
   */
  encryption_key_env?: string;
  /**
   * Registered client IDs explicitly allowed to submit agent jobs.
   */
  agent_submit_clients?: string[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DetectorConfig".
 */
export interface DetectorConfig {
  implementation: string;
  startThreshold?: number;
  endThreshold?: number;
  /**
   * Consecutive speech duration before barge-in, default 64 ms. Rounded up to the 32 ms Silero cadence, with a minimum of two frames.
   */
  minSpeechMs?: number;
  /**
   * Consecutive below-threshold silence before speech end, default 800 ms. Rounded up to the 32 ms model cadence.
   */
  redemptionMs?: number;
  /**
   * Ducking suspicion threshold, default 0.5. Independent of hard-stop confirmation.
   */
  suspectThreshold?: number;
  /**
   * Consecutive suspicion duration, default 64 ms. At least two 32 ms frames.
   */
  suspectMs?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "PlayerConfig".
 */
export interface PlayerConfig {
  startupMs?: number;
  minMs?: number;
  maxMs?: number;
  backlogMs?: number;
  /**
   * Trim only digital silence while catching up with queued audio (default true).
   */
  trimBacklogSilence?: boolean;
  /**
   * Rendered output RMS silence threshold, default 0.001 (-60 dBFS).
   */
  outputSilenceRms?: number;
  /**
   * Continuous rendered quiet before output ends, default 600 ms.
   */
  outputSilenceMs?: number;
  /**
   * Requested RTC receiver jitter-buffer target in milliseconds (default 100). A hint, not a cap. Null keeps browser defaults.
   */
  rtcJitterBufferTargetMs?: number | null;
  ducking?: DuckingConfig;
  /**
   * Maximum mute after local speech end without provider confirmation, default 400 ms.
   */
  rtcSpeechEndReleaseMs?: number;
  /**
   * Maximum mute after a stop without sustained local speech or provider confirmation, default 1200 ms.
   */
  rtcFalseStopMs?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DuckingConfig".
 */
export interface DuckingConfig {
  /**
   * Enable speech-suspicion ducking, default true.
   */
  enabled?: boolean;
  /**
   * Fixed output gain while ducked, default 0.25. RTC may attenuate further with weak measured ERLE.
   */
  level?: number;
  /**
   * Fade to ducked gain, default 40 ms.
   */
  attackMs?: number;
  /**
   * Minimum duck duration, default 750 ms. Reference, not measured here.
   */
  minMs?: number;
  /**
   * Hold after suspicion ends, default 300 ms. Reference, not measured here.
   */
  tailMs?: number;
  /**
   * Return duration, default 1000 ms. Reference, not measured here.
   */
  releaseMs?: number;
  /**
   * Return steps, default 20. Reference, not measured here.
   */
  releaseSteps?: number;
  /**
   * RTC ERLE reference in dB, default 8. Below it, add up to this much attenuation. Missing ERLE uses fixed gain.
   */
  erleDbForConfiguredDuckingDepth?: number;
  /**
   * Device policy for suspicion ducking, default same_group. Unknown groups allow ducking.
   */
  devices?: "everywhere" | "same_group" | "nowhere";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveProfile".
 */
export interface LiveProfile {
  adapter?: AdapterName;
  adapters?: {
    [k: string]: AdapterProfile;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterProfile".
 */
export interface AdapterProfile {
  gptOptions?: GptLiveOptions;
  secrets?: {
    [k: string]: string;
  };
  [k: string]:
    | AdapterSettingValue
    | GptLiveOptions
    | {
        [k: string]: string;
      }
    | undefined;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptLiveOptions".
 */
export interface GptLiveOptions {
  store?: boolean;
  safety_identifier?: string;
  acknowledgement_delay_ms?: number;
  functionStrict?: boolean;
  responses?: GptResponsesOptions;
  decisions?: {
    model: string;
    questions: GptDecisionQuestions;
  };
  /**
   * @maxItems 2
   */
  triggers?:
    | []
    | [
        {
          type: "decisions";
          direction: "input" | "output";
          decisions: {
            questions: GptDecisionQuestions;
          };
        }
      ]
    | [
        {
          type: "decisions";
          direction: "input" | "output";
          decisions: {
            questions: GptDecisionQuestions;
          };
        },
        {
          type: "decisions";
          direction: "input" | "output";
          decisions: {
            questions: GptDecisionQuestions;
          };
        }
      ];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptResponsesOptions".
 */
export interface GptResponsesOptions {
  parallel_tool_calls?: boolean;
  max_output_tokens?: number;
  service_tier?: "auto" | "default" | "fast_tier_temp_pilot" | "flex" | "priority" | "ultrafast";
  reasoning?: {
    effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh";
    summary?: "auto" | "concise" | "detailed";
  };
  text?: {
    verbosity?: "low" | "medium" | "high";
  };
  tool_choice?:
    | ("auto" | "none" | "required")
    | {
        type: string;
        [k: string]: JsonValue | string;
      };
  hostedTools?: {
    type: "web_search" | "file_search" | "code_interpreter" | "image_generation";
  }[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RecoveryConfig".
 */
export interface RecoveryConfig {
  /**
   * Maximum seconds of unplayed audio to retain within the 32 MiB safety limit. Zero disables replay.
   */
  bufferSeconds?: number;
  briefAfterSeconds?: number;
  /**
   * Close the upstream connection after this much time without a browser. Zero disables the local deadline (default).
   */
  graceSeconds?: number;
  /**
   * Minimum spacing between new provider sessions. Zero disables this extra delay (default).
   */
  renewalMinSeconds?: number;
  /**
   * Optional maximum renewals before a connection stabilizes. Omitting the setting allows unlimited renewals.
   */
  maxRenewals?: number;
  refreshIntervalSeconds?: number;
  /**
   * Optional earlier context bridge and startup fraction. The technical maximum is selected by the runtime.
   */
  contextRenewalRatio?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HttpTool".
 */
export interface HttpTool {
  name: string;
  description: string;
  parameters: JsonValue;
  method: "GET" | "HEAD" | "OPTIONS" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: {
    [k: string]: string | HttpHeaderSecret;
  };
  body?: JsonValue;
  allow_private_network?: boolean;
  allow_redirects?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HttpHeaderSecret".
 */
export interface HttpHeaderSecret {
  secret: string;
  prefix?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SearchConfig".
 */
export interface SearchConfig {
  provider: "brave" | "tavily" | "exa" | "searxng" | "mcp";
  api_key?: string;
  secret_store?: string;
  base_url?: string;
  /**
   * Optional session-wide search attempt limit. Omitted means unlimited.
   */
  max_calls_per_session?: number;
  mcp_server?: string;
  mcp_tool?: string;
  mcp_query_argument?: string;
  mcp_count_argument?: string;
  /**
   * Search API JSON response byte limit, default 8388608 (8 MiB).
   */
  response_bytes?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebFetchConfig".
 */
export interface WebFetchConfig {
  allowed_domains?: string[];
  blocked_domains?: string[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SourceConfig".
 */
export interface SourceConfig {
  skill_paths?: string[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "IdleConfig".
 */
export interface IdleConfig {
  policy?: string;
  closeAfterSeconds?: number;
  standbyAfterSeconds?: number;
  awayAfterSeconds?: number;
  activeMaxPerMinute?: number;
  inputBufferSeconds?: number;
  /**
   * Limit wakes per hour. Zero disables the limit (default).
   */
  maxWakesPerHour?: number;
  wakeMinSeconds?: number;
  /**
   * Optional deadline for delegated continuation. Zero disables it (default).
   */
  continuationTimeoutSeconds?: number;
  /**
   * End an active-policy conversation after this many quiet seconds. Zero disables it (default).
   */
  safetyCloseAfterSeconds?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentProfile".
 */
export interface AgentProfile {
  backend: string;
  command?: string;
  args?: string[];
  cwd?: string;
  rules?: string[];
  skills?: string[];
  mcpServers?: JsonValue[];
  sessionRef?: string;
  operations?: {
    [k: string]: string;
  };
  /**
   * Optional ACP startup deadline in milliseconds. Omit or set to zero to wait for readiness, failure or cancellation.
   */
  startTimeoutMs?: number;
  requestTimeoutMs?: number;
  operationTimeoutMs?: number;
  sender?: string;
  minimum_effect_guarantee?: EffectGuarantee;
  model?: ModelConfig;
  limits?: BuiltinLimits;
  prompt?: string;
  env_allow?: string[];
  effect_guarantee?: "opaque";
  env?: {
    [k: string]: AgentLiteral;
  };
  session_meta?: AgentSessionMetadata;
  harness?: string;
  harness_model?: string;
  /**
   * Opt into Codex translation of OVH rules and skills. Native discovery is the default.
   */
  translate_sources?: boolean;
  /**
   * ACP silence guard in milliseconds. Defaults to two hours; zero disables it. Paused while waiting for input.
   */
  idleTimeoutMs?: number;
  /**
   * Maximum simultaneous tasks for this agent profile. ACP defaults to two. Other backends use their declared limit. Zero disables the profile limit.
   */
  maxConcurrentTasks?: number;
  /**
   * Maximum tasks waiting per agent. Omit or set to zero for no queue limit.
   */
  queueLimit?: number;
  acpSession?: AcpSessionSettings;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelConfig".
 */
export interface ModelConfig {
  adapter: string;
  model: string;
  /**
   * OpenAI text endpoint. Defaults to Responses for openai, Chat Completions for openai-compatible.
   */
  api?: "responses" | "chat-completions";
  /**
   * Stream text by default. Set false for a single response body.
   */
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  top_k?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  seed?: number;
  stop_sequences?: string[];
  reasoning_effort?: string;
  text_verbosity?: string;
  /**
   * OpenAI response storage. Omit to use the provider default.
   */
  store?: boolean;
  api_key?: string;
  secret_store?: string;
  /**
   * OpenAI-compatible endpoints only: send reasoning.enabled when explicitly configured.
   */
  reasoning_enabled?: boolean;
  base_url?: string;
  context_window_tokens?: number;
  max_output_tokens?: number;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  /**
   * Explicit AI SDK provider options, including reasoning controls.
   */
  provider_options?: {
    [k: string]: JsonValue;
  };
  /**
   * OpenAI-compatible endpoints only: explicitly send thinking.type enabled or disabled (DeepSeek).
   */
  thinking_enabled?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BuiltinLimits".
 */
export interface BuiltinLimits {
  /**
   * Optional explicit budget. No default limit.
   */
  maxSteps?: number;
  /**
   * Optional explicit budget. No default limit.
   */
  maxCalls?: number;
  /**
   * Optional explicit budget. No default limit.
   */
  maxTokens?: number;
  /**
   * Optional explicit budget. No default limit.
   */
  maxContextChars?: number;
  /**
   * Optional explicit budget. No default limit.
   */
  maxOutputTokens?: number;
  /**
   * Optional explicit budget. No default limit.
   */
  taskTimeoutMs?: number;
  stepTimeoutMs?: number;
  /**
   * Maximum active tasks in the built-in loop. Zero disables the limit.
   */
  maxConcurrentTasks?: number;
  maxCostUsd?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSessionMetadata".
 */
export interface AgentSessionMetadata {
  [k: string]: AgentSessionValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AcpSessionSettings".
 */
export interface AcpSessionSettings {
  /**
   * Model ID advertised by the ACP agent.
   */
  model?: string;
  /**
   * Mode ID advertised by the ACP agent.
   */
  mode?: string;
  /**
   * Values for the session config option IDs advertised by the ACP agent.
   */
  options?: {
    [k: string]: string | boolean;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SummaryConfig".
 */
export interface SummaryConfig {
  adapter: string;
  model?: string;
  instructions?: string;
  reasoningEffort?: string;
  /**
   * Allow OpenAI to store summary responses for later retrieval.
   */
  store?: boolean;
  /**
   * Network inactivity deadline in milliseconds. Omit or set zero to disable.
   */
  networkIdleMs?: number;
  debounceSeconds?: number;
  intervalSeconds?: number;
  maxUsdPerHour?: number;
  inputUsdPerMillion?: number;
  outputUsdPerMillion?: number;
  /**
   * Provider context window in tokens, required for custom summary models.
   */
  contextWindowTokens?: number;
  /**
   * Provider output limit for a custom model, required with an hourly budget.
   */
  maxOutputTokens?: number;
  api_key?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ReportConfig".
 */
export interface ReportConfig {
  backlogMs?: number;
  sustainedBacklogSeconds?: number;
  silenceGraceSeconds?: number;
  wakeReadyMs?: number;
  firstWordMs?: number;
  falseStopWindowMs?: number;
  /**
   * Report continuous received sound suppressed after speech end beyond this duration, default 5 seconds.
   */
  rtcMutedOutputSeconds?: number;
  inactiveProviderSeconds?: number;
  liveUsdPerMinute?: number | null;
  rtcJitterBufferMinMs?: number;
  rtcJitterBufferMaxMs?: number;
  rtcConcealmentRatio?: number;
  rtcPacketLossRatio?: number;
  /**
   * Optional measured-path RTT reference in milliseconds. Zero disables the light (default).
   */
  rtcRttMs?: number;
  rtcIceConnectedMs?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretReference".
 */
export interface SecretReference {
  store: string;
  name: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalSettings".
 */
export interface ApprovalSettings {
  mode: ApprovalMode;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttachmentPolicy".
 */
export interface AttachmentPolicy {
  maxBytes?: number;
  maxPerMessage?: number;
  /**
   * @minItems 1
   */
  mediaTypes?: [string, ...string[]];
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
  selectedAdapter?: {
    name: string;
    origin: string;
  };
  mcp?: ResolvedSources;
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
    /**
     * Use a shared loopback listener or a separate local API port. Defaults to local for an external origin or non-loopback bind.
     */
    api_scope?: "loopback" | "local";
    /**
     * Loopback API listener port in local scope. Zero selects an available port.
     */
    api_port?: number;
  };
  auth: {
    mode: "none" | "token" | "oidc";
    token_env?: string;
    oidc?: OidcConfig;
    remote_oauth?: RemoteOAuthConfig;
  };
  profile: {
    prompt?: string;
    strings: {
      [k: string]: string;
    };
    budget: number;
    backend_prompt?: string;
    detector?: DetectorConfig;
    player?: PlayerConfig;
    earcons?: boolean;
    earcon_assets?: {
      [k: string]: string;
    };
    live: LiveProfile;
    recovery?: RecoveryConfig;
    tools?: {
      enabled?: string[];
      files?: {
        root?: string;
      };
      timeout_ms?: number;
      output_bytes?: number;
      search_backend?: string;
      http?: HttpTool[];
      http_directory?: string;
      http_secret_origins?: {
        [k: string]: string[];
      };
      http_private_origins?: string[];
      http_timeout_ms?: number;
      http_page_chars?: number;
      http_response_bytes?: number;
      http_storage_bytes?: number;
      http_max_redirects?: number;
      http_redirect_origins?: string[];
      http_result_ttl_ms?: number;
      search?: SearchConfig;
      web_fetch?: WebFetchConfig;
    };
    mcp_servers?: string[];
    skills?: string[];
    sources?: SourceConfig;
    language?: string;
    idle?: IdleConfig;
    agents?: {
      [k: string]: AgentProfile;
    };
    summary?: SummaryConfig;
    report?: ReportConfig;
    minimum_effect_guarantee?: EffectGuarantee;
    credentials?: {
      [k: string]: SecretReference;
    };
    secret_store?: string;
    base_url?: string;
    /**
     * Maximum direct ACP child processes across this runtime, including starting and exiting children. Defaults to four. Zero disables the runtime limit.
     */
    agent_process_limit?: number;
    /**
     * Additional trusted CLIs with literal subcommands for scoped execute approvals. Unsafe forwarding subcommands remain single-use.
     */
    approval_programs?: string[];
    /**
     * Maximum events replayed after a browser reconnect. Defaults to 10000.
     */
    event_replay_limit?: number;
    approvals?: ApprovalSettings;
    agent_jobs?: {
      agents?: string[];
      require_idle_voice?: boolean;
    };
    attachments?: AttachmentPolicy;
    dispatcher?: ModelConfig;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ResolvedSources".
 */
export interface ResolvedSources {
  instructions: RuleSource[];
  skills: SkillSource[];
  mcpServers: McpSource[];
  hooks: HookCommand[];
  origins: {
    [k: string]: string;
  };
  diagnostics?: string[];
  agentDefinitions?: AgentDefinitionSource[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RuleSource".
 */
export interface RuleSource {
  path: string;
  text: string;
  source: string;
  trusted: boolean;
  truncated?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillSource".
 */
export interface SkillSource {
  name: string;
  description: string;
  path: string;
  source: string;
  truncated?: boolean;
  trusted?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpSource".
 */
export interface McpSource {
  name: string;
  config: McpServerConfig;
  source: string;
  qualifiedNames?: string[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpServerConfig".
 */
export interface McpServerConfig {
  transport: string;
  command?: string;
  args?: string[];
  env_vars?: string[];
  url?: string;
  bearer_token_env_var?: string;
  enabled_tools?: string[];
  disabled_tools?: string[];
  oauth?: boolean;
  oauth_client_id?: string;
  oauth_redirect_uri?: string;
  timeout_ms?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HookCommand".
 */
export interface HookCommand {
  command: string;
  args?: string[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentDefinitionSource".
 */
export interface AgentDefinitionSource {
  name: string;
  description: string;
  path: string;
  source: string;
  format: "claude-markdown" | "codex-toml" | "opencode-markdown";
  trusted: boolean;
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
 * via the `definition` "LiveAdapterDescriptor".
 */
export interface LiveAdapterDescriptor {
  id: AdapterName;
  label: string;
  status: "stable" | "experimental";
  contractVersion: 1;
  configVersion: number;
  protocolRevision: string;
  /**
   * @minItems 1
   */
  transports: ["websocket" | "webrtc", ...("websocket" | "webrtc")[]];
  audio: {
    input: {
      encoding: "pcm16le";
      sampleRate: number;
      channels: 1;
    };
    output: {
      encoding: "pcm16le";
      sampleRate: number;
      channels: 1;
    };
    conversion: "none" | "input-resample" | "bidirectional";
  };
  interruption: {
    sources: ("provider" | "local")[];
    manualStop: "supported" | "unsupported" | "unverified";
  };
  settings: LiveSettingField[];
  secrets: {
    slot: string;
    label: string;
    required: boolean;
    defaultEnv?: string;
  }[];
  tools: {
    /**
     * @minItems 1
     */
    modes: [
      "none" | "client" | "responses" | "native" | "decisions",
      ...("none" | "client" | "responses" | "native" | "decisions")[]
    ];
    hostedTools: string[];
  };
  context: {
    injection: "unsupported" | "acknowledged" | "unacknowledged";
    windowTokens?: number;
    appendTokens?: number;
  };
  resume: "supported" | "unsupported" | "unverified";
  fork?: "supported";
  usage: {
    unit: "none" | "seconds" | "tokens";
    reporting?: "delta" | "cumulative";
    pricing?: {
      version: string;
      rates: {
        [k: string]: number;
      };
    };
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettingField".
 */
export interface LiveSettingField {
  key: string;
  label: string;
  description?: string;
  kind: "choice" | "string" | "integer" | "number" | "boolean";
  /**
   * Allows entering a provider value in addition to the suggested choices.
   */
  customChoice?: boolean;
  writable: "browser" | "profile";
  default?: string | number | boolean;
  visibleWhen?: {
    key: string;
    value: string | number | boolean;
  };
  /**
   * @minItems 1
   */
  options?: [
    {
      value: string;
      label: string;
    },
    ...{
      value: string;
      label: string;
    }[]
  ];
  minimum?: number;
  maximum?: number;
  step?: number;
  unit?: string;
  presets?: number[];
  unlimitedAtZero?: boolean;
  group?: "voice" | "detection" | "limits";
  /**
   * Internal units per unit shown in the browser.
   */
  displayScale?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveUsageModality".
 */
export interface LiveUsageModality {
  text: number;
  audio: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveUsageTokens".
 */
export interface LiveUsageTokens {
  input: LiveUsageModality;
  output: LiveUsageModality;
  thoughts: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveCapabilities".
 */
export interface LiveCapabilities {
  duplex: "full" | "turn-based";
  toolMode: "none" | "client" | "responses" | "native" | "decisions";
  protocolRevision: string;
  audio?: {
    encoding: "pcm16le";
    sampleRate: number;
    channels: 1;
  };
  outputSpan?: "observed" | "estimated" | "unknown";
  cancel?: "supported" | "unsupported" | "unverified";
  resume?: "supported" | "unsupported" | "unverified";
  contextLimit?: number;
  autoRollover?: "supported" | "unsupported" | "unverified";
  idleCapabilities?: IdleCapabilities;
  imageInput?: boolean;
  /**
   * Whether live context injection has a provider acknowledgement.
   */
  contextInjection?: "acknowledged" | "unacknowledged" | "unsupported";
  typedInput?: "acknowledged" | "text-model";
  interruptionSources?: ("provider" | "local")[];
  detectionSettings?: ("startSensitivity" | "endSensitivity" | "prefixPaddingMs" | "silenceDurationMs")[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "IdleCapabilities".
 */
export interface IdleCapabilities {
  activeBilling: {
    currency: string;
    perMinute: number | null;
    roundingSeconds: number | null;
  };
  standby: "supported" | "unsupported" | "unverified";
  speechWake: "supported" | "unsupported" | "unverified";
  messageWake: "supported" | "unsupported" | "unverified";
  reopen: "supported" | "unsupported" | "unverified";
  restoration: "provider" | "history" | "none" | "unverified";
  initializationSeconds: number | null;
  standbyBilling?: {
    currency: string;
    perMinute: number;
    roundingSeconds: number;
  };
  standbyTimeoutSeconds?: {
    min: number;
    max: number;
  };
  microphoneRequired?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptForkDelegation".
 */
export interface GptForkDelegation {
  type: "responses";
  acknowledgement_delay_ms?: number;
  responses: {
    [k: string]: JsonValue;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptForkWebSocketStart".
 */
export interface GptForkWebSocketStart {
  type: string;
  session: {
    store?: boolean;
    delegation?: GptForkDelegation;
    audio?: {
      format:
        | {
            type: "audio/pcm";
            rate: 16000 | 24000;
          }
        | {
            type: "audio/pcmu" | "audio/pcma";
          };
    };
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptForkWebRtcRequest".
 */
export interface GptForkWebRtcRequest {
  session?: {
    store?: boolean;
    delegation?: GptForkDelegation;
    client?: {
      data_channel: {
        /**
         * @maxItems 0
         */
        allowed_client_events: [];
        allowed_server_events: {
          type: string;
        }[];
      };
    };
  };
  transport: {
    type: "webrtc";
    sdp: string;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GptWebRtcSessionResponse".
 */
export interface GptWebRtcSessionResponse {
  session: {
    id: string;
    expires_at?: number;
    store?: boolean;
    [k: string]: unknown;
  };
  transport: {
    type: "webrtc";
    sdp: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveConnect".
 */
export interface LiveConnect {
  instructions: ProfileText;
  history: HistoryItem[];
  providerGen: number;
  model?: string;
  language?: string;
  voice?: string;
  backendModel?: string;
  backendInstructions?: ProfileText;
  audioFormat?: GptAudioFormat;
  gptOptions?: GptLiveOptions;
  wakeThreshold?: number;
  tools?: LiveTool[];
  stateBrief?: ProfileText | ExternalEnvelope;
  hostedTools?: HostedTool[];
  idle?: IdleConfig;
  summaryBrief?: ExternalEnvelope;
  historyBoundary?: ProfileText;
  historyBrief?: ExternalEnvelope;
  delegation?: "responses" | "client" | "decisions";
  contextRenewalRatio?: number;
  /**
   * Client pending-confirmation lifetime in seconds. Zero disables it (default).
   */
  confirmationTimeoutSeconds?: number;
  interruptionSource?: "provider" | "local";
  startSensitivity?: "low" | "high";
  endSensitivity?: "low" | "high";
  prefixPaddingMs?: number;
  silenceDurationMs?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveTool".
 */
export interface LiveTool {
  name: string;
  description: string;
  effect?: "read" | "write" | "unknown";
  parameters: JsonValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HostedTool".
 */
export interface HostedTool {
  type: string;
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
  effectGuarantee?: EffectGuarantee;
  maxConcurrentTasks?: number;
  operationIdempotency?: {
    submit: "connection" | "durable" | "none";
    steer: "connection" | "durable" | "none";
    cancel: "connection" | "durable" | "none";
    answer: "connection" | "durable" | "none";
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSubmission".
 */
export interface AgentSubmission {
  agentId: AgentId;
  taskId: TaskId;
  sessionId: SessionId;
  prompt: TaskText;
  idempotencyKey: string;
  title?: string;
  conversationId: ConversationId;
  attachments?: AttachmentContent[];
  resumeSessionId?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttachmentContent".
 */
export interface AttachmentContent {
  attachment: ConversationAttachment;
  data: string;
  historical?: boolean;
  external: ExternalEnvelope;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationAttachment".
 */
export interface ConversationAttachment {
  id: AttachmentId;
  conversationId: ConversationId;
  name: string;
  mediaType: string;
  size: number;
  kind: "image" | "file";
  reference: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentAcceptance".
 */
export interface AgentAcceptance {
  state: "accepted";
  taskId: TaskId;
  startState?: "starting" | "confirmed" | "unconfirmed" | "queued";
  backendSessionId?: string;
  taskGeneration?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskToolResultInput".
 */
export interface TaskToolResultInput {
  id: string | null;
  offset: number;
  length: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioHeader".
 */
export interface AudioHeader {
  version: 1;
  clientGen: number;
  providerGen: number;
  playbackEpoch: number;
  segment: number;
  position: number;
  sampleRate: 24000;
  samples: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioWelcome".
 */
export interface AudioWelcome {
  type: "welcome";
  clientGen: number;
  providerGen: number;
  playbackEpoch: number;
  detector: DetectorConfig;
  player: PlayerConfig;
  earcons: boolean;
  strings: {
    [k: string]: string;
  };
  earconAssets?: {
    [k: string]: string;
  };
  resumeToken?: string;
  resumed?: boolean;
  language?: string;
  transport?: string;
  interruptionSource?: "provider" | "local";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioSignal".
 */
export interface AudioSignal {
  type: "connection";
  reason: string;
  providerGen: number;
  playbackEpoch?: number;
  power?: string;
  sdp?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HooksLayer".
 */
export interface HooksLayer {
  config_version: 1;
  pre_tool?: HookCommand[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ToolCallData".
 */
export interface ToolCallData {
  scope: string;
  providerCallId: string;
  providerGen: number;
  name: string;
  input: JsonValue;
  result?: ExternalInput;
  taskId?: TaskId;
  step?: number;
  index?: number;
  typedMessageId?: TypedMessageId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BashInput".
 */
export interface BashInput {
  command: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ReadInput".
 */
export interface ReadInput {
  path: string;
  offset: number;
  limit: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WriteInput".
 */
export interface WriteInput {
  path: string;
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EditInput".
 */
export interface EditInput {
  path: string;
  old: string;
  replacement: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GlobInput".
 */
export interface GlobInput {
  pattern: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GrepInput".
 */
export interface GrepInput {
  pattern: string;
  glob: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebFetchInput".
 */
export interface WebFetchInput {
  url: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "PreToolInput".
 */
export interface PreToolInput {
  schema: 1;
  callId: string;
  sessionId: SessionId;
  toolName: string;
  qualifiedName: string;
  /**
   * Identity of the MCP tool and its advertised definition for approval decisions.
   */
  approvalKey?: string;
  source: string;
  arguments: JsonValue;
  workingFolder: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentOption".
 */
export interface AgentOption {
  id: string;
  label: string;
  kind?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentLaunch".
 */
export interface AgentLaunch {
  agentId: AgentId;
  cwd: string;
  command: string;
  args: string[];
  rules: string[];
  skills: string[];
  mcpServers: JsonValue[];
  /**
   * Optional ACP startup deadline in milliseconds. Omit or set to zero to wait for readiness, failure or cancellation.
   */
  startTimeoutMs?: number;
  requestTimeoutMs?: number;
  operationTimeoutMs?: number;
  ruleText?: string;
  env_allow?: string[];
  env?: {
    [k: string]: AgentLiteral;
  };
  session_meta?: AgentSessionMetadata;
  launcher?: string;
  harness_model?: string;
  /**
   * Opt into Codex translation of OVH rules and skills. Native discovery is the default.
   */
  translate_sources?: boolean;
  /**
   * ACP silence guard in milliseconds. Defaults to two hours; zero disables it. Paused while waiting for input.
   */
  idleTimeoutMs?: number;
  acpSession?: AcpSessionSettings;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentResult".
 */
export interface AgentResult {
  taskId: TaskId;
  state: AgentStatus;
  output: string;
  activity?: AgentActivity;
  outputTruncated?: boolean;
  agent?: string;
  title?: string;
  statusError?: string;
  /**
   * Active ACP silence warning duration. Absent when responsive; does not imply task termination.
   */
  silenceMs?: number;
  taskGeneration?: number;
  rejectionCode?: AgentRejectionCode;
  statusNotice?: string;
  usage?: BuiltinUsage;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentActivity".
 */
export interface AgentActivity {
  /**
   * @maxItems 32
   */
  toolCalls: AgentToolActivity[];
  /**
   * @maxItems 32
   */
  plan: AgentPlanEntry[];
  truncated: boolean;
  observedAt: string;
  freshness: "current" | "historical" | "unknown";
  /**
   * @maxItems 32
   */
  subagents: AgentSubagentActivity[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentToolActivity".
 */
export interface AgentToolActivity {
  toolCallId: string;
  title: string;
  kind: "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "switch_mode" | "other";
  status: "pending" | "in_progress" | "completed" | "failed";
  isSubagent: boolean;
  name?: string;
  background?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentPlanEntry".
 */
export interface AgentPlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSubagentActivity".
 */
export interface AgentSubagentActivity {
  id: string;
  title: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled" | "unknown";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BuiltinUsage".
 */
export interface BuiltinUsage {
  contextWindowTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  contextUsageRatio?: number;
  totalTokens: number;
  costUsd?: number;
  prunedOutputs: number;
  compactions: number;
  warning?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "PendingInput".
 */
export interface PendingInput {
  requestId: RequestId;
  source: string;
  correlationId: string;
  kind: "permission" | "input";
  question: string;
  options: AgentOption[];
  details: JsonValue;
  expiresAt?: string;
  taskId?: TaskId;
  backendGen?: number;
  approval?: ApprovalTarget;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalTarget".
 */
export interface ApprovalTarget {
  action: "execute" | "read" | "edit" | "fetch" | "mcp";
  target: string;
  context: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RequestAnswer".
 */
export interface RequestAnswer {
  requestId: RequestId;
  outcome: "answered" | "declined" | "timeout";
  optionId?: string;
  text?: string;
  content?: JsonValue;
  scope?: ApprovalScope;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentEvent".
 */
export interface AgentEvent {
  type: "progress" | "request" | "completed" | "failed" | "lost" | "queued" | "starting";
  agentId: AgentId;
  taskId: TaskId;
  backendGen: number;
  output?: string;
  request?: PendingInput;
  state?: AgentStatus;
  activity?: AgentActivity;
  /**
   * Active ACP silence warning duration. Absent when responsive; does not imply task termination.
   */
  silenceMs?: number;
  taskGeneration?: number;
  backendSessionId?: string;
  rejectionCode?: AgentRejectionCode;
  usage?: BuiltinUsage;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentEventAck".
 */
export interface AgentEventAck {
  accepted: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "UserRequestAnswer".
 */
export interface UserRequestAnswer {
  requestId: RequestId;
  outcome: "answered" | "declined";
  optionId?: string;
  text?: string;
  content?: JsonValue;
  scope?: ApprovalScope;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentListInput".
 */
export interface AgentListInput {}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentStartInput".
 */
export interface AgentStartInput {
  agent: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSubmitInput".
 */
export interface AgentSubmitInput {
  agent: string;
  prompt: string;
  idempotency_key: string;
  /**
   * Uploaded attachment IDs from this conversation. At most 20 unique IDs.
   */
  attachments?: string[] | null;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent.
   */
  resume_task_id?: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTaskInput".
 */
export interface AgentTaskInput {
  task_id: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSteerInput".
 */
export interface AgentSteerInput {
  task_id: string;
  prompt: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RequestAnswerToolInput".
 */
export interface RequestAnswerToolInput {
  request_id: string;
  outcome: "answered" | "declined";
  option_id: string | null;
  text: string | null;
  /**
   * JSON object matching the pending form schema, or null.
   */
  content_json: string | null;
  /**
   * Only the scope explicitly chosen by the user after reading the concrete action and target aloud. Missing or null means once.
   */
  scope: "once" | "task" | "session" | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "NotifyInput".
 */
export interface NotifyInput {
  text: string;
  priority: MessagePriority;
  sender: string;
  key?: string;
  idempotency_key?: string;
  task_id?: TaskId;
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AskInput".
 */
export interface AskInput {
  question: string;
  sender: string;
  idempotency_key: string;
  /**
   * @maxItems 20
   */
  options?:
    | []
    | [AgentOption]
    | [AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ];
  wait_seconds?: number;
  expires_in?: number;
  task_id?: TaskId;
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageData".
 */
export interface MessageData {
  type: "notify" | "ask";
  sender: string;
  principal: string;
  priority: MessagePriority;
  text: string;
  createdAt: string;
  key?: string;
  expiresAt?: string;
  requestId?: RequestId;
  answer?: RequestAnswer;
  originId?: string;
  idempotency_key?: string;
  requestedPriority?: MessagePriority;
  options?: AgentOption[];
  updatedAt?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageView".
 */
export interface MessageView {
  message: Message;
  details: MessageData;
  attempts: Attempt[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageLookup".
 */
export interface MessageLookup {
  message_id: MessageId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AskAnswerInput".
 */
export interface AskAnswerInput {
  msg_id: string;
  answer: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DeliveryReceipt".
 */
export interface DeliveryReceipt {
  outcome: "accepted" | "transportAccepted" | "attributed" | "played" | "interrupted" | "uncertain";
  interruptionReason?: "speech" | "manual";
  progress?: PlaybackProgress;
  evidence?: DeliveryEvidence;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpLayer".
 */
export interface McpLayer {
  config_version: 1;
  import_codex?: boolean;
  codex_path?: string;
  servers?: {
    [k: string]: McpServerConfig;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpListInput".
 */
export interface McpListInput {}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpDiscoverInput".
 */
export interface McpDiscoverInput {
  server: string;
  cursor?: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpServerInput".
 */
export interface McpServerInput {
  server: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpContextInput".
 */
export interface McpContextInput {
  server: string;
  action: "resources" | "templates" | "resource" | "prompts" | "prompt" | "subscribe" | "unsubscribe";
  cursor: string | null;
  target: string | null;
  arguments: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpResultInput".
 */
export interface McpResultInput {
  result_id: string;
  offset: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpResultPage".
 */
export interface McpResultPage {
  resultId: string;
  output: string;
  total: number;
  nextOffset: number | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpCallInput".
 */
export interface McpCallInput {
  name: string;
  arguments: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SummaryUsage".
 */
export interface SummaryUsage {
  inputTokens: number;
  outputTokens: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SummaryResult".
 */
export interface SummaryResult {
  summary: CompactionSummary;
  usage: SummaryUsage;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CompactionSummary".
 */
export interface CompactionSummary {
  conversation: string;
  important: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Conversation".
 */
export interface Conversation {
  id: ConversationId;
  sessionId: SessionId;
  title: string;
  createdAt: string;
  lastActivityAt: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelToolCall".
 */
export interface ModelToolCall {
  name: string;
  input: JsonValue;
  id?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelStep".
 */
export interface ModelStep {
  text: string;
  toolCalls: ModelToolCall[];
  finish: "stop" | "tools" | "limit";
  tokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  messages?: JsonValue[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelExchange".
 */
export interface ModelExchange {
  response: ModelStep;
  results: ExternalEnvelope[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelTurn".
 */
export interface ModelTurn {
  instructions: ProfileText;
  task: TaskText;
  exchanges: ModelExchange[];
  tools: LiveTool[];
  maxOutputTokens?: number;
  summary?: ExternalEnvelope;
  compact?: boolean;
  attachments?: AttachmentContent[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretWrite".
 */
export interface SecretWrite {
  reference: string;
  value: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretAudit".
 */
export interface SecretAudit {
  name: string;
  store: string;
  actor: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskEffectCall".
 */
export interface TaskEffectCall {
  name: string;
  input: JsonValue;
  taskId: TaskId;
  step: number;
  index: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTasksInput".
 */
export interface AgentTasksInput {
  offset: number | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTaskPage".
 */
export interface AgentTaskPage {
  /**
   * @maxItems 10
   */
  tasks:
    | []
    | [AgentResult]
    | [AgentResult, AgentResult]
    | [AgentResult, AgentResult, AgentResult]
    | [AgentResult, AgentResult, AgentResult, AgentResult]
    | [AgentResult, AgentResult, AgentResult, AgentResult, AgentResult]
    | [AgentResult, AgentResult, AgentResult, AgentResult, AgentResult, AgentResult]
    | [AgentResult, AgentResult, AgentResult, AgentResult, AgentResult, AgentResult, AgentResult]
    | [AgentResult, AgentResult, AgentResult, AgentResult, AgentResult, AgentResult, AgentResult, AgentResult]
    | [
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult
      ]
    | [
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult,
        AgentResult
      ];
  total: number;
  offset: number;
  nextOffset: number | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentResultInput".
 */
export interface AgentResultInput {
  task_id: string;
  /**
   * Character offset, null starts at zero.
   */
  offset?: number | null;
  /**
   * Page length in characters, null uses 16000.
   */
  length?: number | null;
  /**
   * Read the text projection or the full ACP session stream as newline-delimited JSON. Offsets are independent for each view.
   */
  view?: "text" | "acp" | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelCapabilities".
 */
export interface ModelCapabilities {
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  inputCostPerToken?: number;
  outputCostPerToken?: number;
  warning?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "HttpResultInput".
 */
export interface HttpResultInput {
  result_id: string;
  offset?: number | null;
  length?: number | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebSearchInput".
 */
export interface WebSearchInput {
  query: string;
  count?: number | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SearchResult".
 */
export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptAttachment".
 */
export interface TranscriptAttachment {
  kind: "image" | "file";
  reference: string;
  name?: string;
  mediaType?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptInput".
 */
export interface TranscriptInput {
  kind?: "input_request" | "task_notice";
  requestId?: RequestId;
  role: "user" | "assistant" | "agent";
  text: string;
  origin: "voice" | "typed" | "agent";
  hearing: "received" | "uncertain" | "heard";
  attachments?: TranscriptAttachment[];
  taskId?: TaskId;
  messageId?: MessageId;
  typedMessageId?: TypedMessageId;
  responseId?: string;
  providerGen?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptEntry".
 */
export interface TranscriptEntry {
  sequence: number;
  conversationId: ConversationId;
  time: string;
  kind?: "input_request" | "task_notice";
  requestId?: RequestId;
  role: "user" | "assistant" | "agent";
  text: string;
  origin: "voice" | "typed" | "agent";
  hearing: "received" | "uncertain" | "heard";
  attachments?: TranscriptAttachment[];
  taskId?: TaskId;
  messageId?: MessageId;
  typedMessageId?: TypedMessageId;
  responseId?: string;
  providerGen?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationPage".
 */
export interface ConversationPage {
  attachments?: AttachmentPolicy;
  conversations: Conversation[];
  selectedId: ConversationId;
  nextCursor?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationView".
 */
export interface ConversationView {
  conversation: Conversation;
  entries: TranscriptEntry[];
  nextCursor?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationSelection".
 */
export interface ConversationSelection {
  conversation: Conversation;
  snapshot: Snapshot;
  audio: {
    url: "/v1/audio";
    protocol: "ovh.audio.v1";
    hello: {
      type: "hello";
      version: 1;
      newStart: true;
      /**
       * @maxItems 16
       */
      capabilities?:
        | []
        | [string]
        | [string, string]
        | [string, string, string]
        | [string, string, string, string]
        | [string, string, string, string, string]
        | [string, string, string, string, string, string]
        | [string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string, string, string]
        | [string, string, string, string, string, string, string, string, string, string, string, string, string]
        | [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string
          ]
        | [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string
          ]
        | [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            string
          ];
    };
    transport: "websocket" | "webrtc";
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationDeleted".
 */
export interface ConversationDeleted {
  deletedId: ConversationId;
  selectedId: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationBusy".
 */
export interface ConversationBusy {
  error: string;
  tasks: Task[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpNotifyInput".
 */
export interface McpNotifyInput {
  text: string;
  priority: MessagePriority;
  sender?: string;
  key?: string;
  idempotency_key?: string;
  task_id?: TaskId;
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpAskInput".
 */
export interface McpAskInput {
  question: string;
  sender?: string;
  idempotency_key: string;
  /**
   * @maxItems 20
   */
  options?:
    | []
    | [AgentOption]
    | [AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption, AgentOption]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ]
    | [
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption,
        AgentOption
      ];
  wait_seconds?: number;
  expires_in?: number;
  task_id?: TaskId;
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalModeChanged".
 */
export interface ApprovalModeChanged {
  mode: ApprovalMode;
  previous: ApprovalMode;
  folder: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalModeToolInput".
 */
export interface ApprovalModeToolInput {
  mode: "get" | "ask" | "auto";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ExternalAgentSubmitInput".
 */
export interface ExternalAgentSubmitInput {
  agent: string;
  prompt: string;
  idempotency_key: string;
  conversation_id?: ConversationId;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent.
   */
  resume_task_id?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ExternalAgentResult".
 */
export interface ExternalAgentResult {
  taskId: TaskId;
  state: AgentStatus;
  agent: string;
  title: string;
  output: string;
  total: number;
  nextOffset: number | null;
  outputTruncated: boolean;
  createdAt: string;
  lastUpdatedAt: string;
  contentKind: "external";
  rejectionCode?: AgentRejectionCode;
  /**
   * The output is a page of newline-delimited AcpOutputEntry records.
   */
  view?: "acp";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ExternalAgentSubmitRequest".
 */
export interface ExternalAgentSubmitRequest {
  agent: string;
  prompt: string;
  idempotency_key?: string;
  conversation_id?: ConversationId;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent.
   */
  resume_task_id?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttachmentUpload".
 */
export interface AttachmentUpload {
  name: string;
  mediaType: string;
  data: string;
}
/**
 * Replace the response suffix at the UTF-16 position. Normal stream fragments append at the end.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TypedMessageDelta".
 */
export interface TypedMessageDelta {
  id: TypedMessageId;
  position: number;
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettingsInput".
 */
export interface LiveSettingsInput {
  adapter?: AdapterName;
  adapters?: {
    [k: string]: AdapterSettingsBlock;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterSettingsBlock".
 */
export interface AdapterSettingsBlock {
  configVersion: number;
  values: AdapterSettingsValues;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterSettingsValues".
 */
export interface AdapterSettingsValues {
  [k: string]: AdapterSettingValue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettings".
 */
export interface LiveSettings {
  selected: AdapterName;
  selectedOrigin: string;
  adapters: LiveAdapterSettings[];
  applies: "next-call";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveAdapterSettings".
 */
export interface LiveAdapterSettings {
  descriptor: LiveSettingsDescriptor;
  values: AdapterSettingsValues;
  defaults: AdapterSettingsValues;
  overrides: AdapterSettingsValues;
  origins: {
    [k: string]: string;
  };
  selectable: boolean;
  issues: string[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettingsDescriptor".
 */
export interface LiveSettingsDescriptor {
  id: AdapterName;
  label: string;
  status: "stable" | "experimental";
  configVersion: number;
  settings: LiveSettingField[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EarconSettingsInput".
 */
export interface EarconSettingsInput {
  enabled?: boolean;
  assets?: {
    [k: string]: EarconChoice;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EarconSettings".
 */
export interface EarconSettings {
  values: EarconSettingsInput;
  defaults: EarconSettingsInput;
  overrides: EarconSettingsInput;
  previews: {
    [k: string]: string;
  };
  profilePreviews: {
    [k: string]: string;
  };
  origins: {
    [k: string]: string;
  };
  applies: "next-call";
  stockPreviews: {
    [k: string]: string;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BrowserSettingsInput".
 */
export interface BrowserSettingsInput {
  live?: LiveSettingsInput;
  earcons?: EarconSettingsInput;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "PublicConfig".
 */
export interface PublicConfig {
  values: {
    server: {
      port: number;
      /**
       * Use a shared loopback listener or a separate local API port. Defaults to local for an external origin or non-loopback bind.
       */
      api_scope?: "loopback" | "local";
      /**
       * Loopback API listener port in local scope. Zero selects an available port.
       */
      api_port?: number;
    };
    profile: {
      live: {
        adapter: AdapterName;
        adapters: {
          [k: string]: {
            [k: string]: AdapterSettingValue;
          };
        };
      };
      earcon_assets?: {
        [k: string]: string;
      };
    };
  };
  origins: {
    [k: string]: string;
  };
  projectTrusted: boolean;
  selectedAdapter: {
    name: string;
    origin: string;
  };
}
/**
 * One newline-delimited record in the durable Agent Client Protocol session stream.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AcpOutputEntry".
 */
export interface AcpOutputEntry {
  phase: "setup" | "history" | "turn";
  capabilities?: JsonValue;
  settings?: JsonValue;
  update?: JsonValue;
  result?: JsonValue;
}
