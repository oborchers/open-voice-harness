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
 * Where delegated work runs. A direct model API is called by OVH. An agent-managed integration controls its own access and may incur costs. The route makes no claims about accounts, plans or prices.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentExecutionRoute".
 */
export type AgentExecutionRoute = "direct_model_api" | "agent_managed" | "unknown";
/**
 * The model and reasoning effort that a task named, in the caller's words.
 */
export type AgentModelChoice = {model?: string; effort?: string};
/**
 * The model and reasoning effort that the agent reported last. 'not reported' when it reports none.
 */
export type AgentRunSettings = {model: string; effort: string; modelName?: string};
/**
 * Why a task could not use its named model or effort. Nothing was sent to the agent.
 */
export type AgentRejectionDetail = {
  setting: "model" | "effort";
  reason: "unsupported" | "unavailable" | "ambiguous" | "unconfirmed";
  requested: string;
  candidates: string[];
  total: number;
  reported?: string;
  saved?: boolean;
};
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
  | "session_settings_failed"
  | "agent_key_missing"
  | "agent_setup_missing";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Record".
 */
export type Record = Task | Message | Request | Call | Turn | Item | Attempt | Agent | Artifact;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactId".
 */
export type ArtifactId = string & {readonly __brand: "ArtifactId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttachmentId".
 */
export type AttachmentId = string & {readonly __brand: "AttachmentId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TypedMessageId".
 */
export type TypedMessageId = string & {readonly __brand: "TypedMessageId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterName".
 */
export type AdapterName = string;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AdapterSettingValue".
 */
export type AdapterSettingValue = string | number | boolean;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "NativeSkillSource".
 */
export type NativeSkillSource = "pi" | "codex" | "claude" | "opencode";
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
 * via the `definition` "SpeechStopEvidence".
 */
export type SpeechStopEvidence = "transcript" | "local";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "IceCandidateKind".
 */
export type IceCandidateKind = "host" | "srflx" | "prflx" | "relay";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioControl".
 */
export type AudioControl =
  | {
      type: "keep_call";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
    }
  | {
      type: "audio_running";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
    }
  | {
      type: "leaving";
    }
  | {
      type: "provider_event";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      connection: number;
      data: string;
      more?: boolean;
    }
  | {
      type: "tool_result_sent";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      toolResult: ToolResultRef;
      sent: boolean;
    }
  | {
      type: "call_start";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      mark: CallStartMark;
    }
  | {
      type: "browser_error";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      kind: "error" | "unhandledrejection";
      message: string;
      id: string;
      part: number;
    }
  | {
      type: "hearing_pcm";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      frame: number;
      rate: number;
      timeMs: number;
      pcm: string;
    }
  | {
      type: "hello";
      version: 1;
      resumeToken?: string;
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
      /**
       * IANA zone of the client, such as Europe/Berlin, for the local time that the model gets. Omit it, or send an unknown name, to use the zone of the server.
       */
      timeZone?: string;
    }
  | {
      type: "clear";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      rendered: number;
      discarded: number;
      reason: "speech" | "manual" | "device";
      /**
       * Evidence that triggered this local speech clear.
       */
      speechEvidence?: SpeechStopEvidence;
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
      /**
       * Why the browser could not start the call. Omit for a normal hang-up.
       */
      startFailure?: "microphone_blocked" | "microphone_missing" | "audio_start_failed";
    }
  | {
      type: "diagnostic";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      time: number;
      sampleRate?: number;
      captureRate?: number;
      channels?: number;
      baseLatencyMs?: number;
      outputLatencyMs?: number;
      audioState?: "running" | "suspended" | "interrupted" | "closed";
      echoCancellation?: boolean;
      noiseSuppression?: boolean;
      autoGainControl?: boolean;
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
      /**
       * A change this page made to the call audio. `time` is the page clock in milliseconds.
       */
      intervention?: {
        target: "output" | "microphone";
        action: "muted" | "lowered" | "paused" | "replaced" | "released";
        reason: string;
      };
      /**
       * How one stretch of received sound, usually one answer, arrived over WebRTC. Every mark is the first time of its kind since the previous report, on the page clock that `time` uses. A missing mark was not observed. No mark proves that anyone heard the answer.
       */
      reception?: {
        /**
         * Number of the media connection in this call.
         */
        connection: number;
        /**
         * The page received the provider's output start.
         */
        announcedMs?: number;
        /**
         * The remote audio track arrived.
         */
        streamMs?: number;
        /**
         * Audio packets arrived after none for at least 600 ms, sampled every 100 ms.
         */
        packetMs?: number;
        /**
         * The remote track reported unmute.
         */
        unmutedMs?: number;
        /**
         * The remote track reported mute.
         */
        mutedMs?: number;
        /**
         * The audio element reported playing.
         */
        playingMs?: number;
        /**
         * The audio element reported pause.
         */
        pausedMs?: number;
        /**
         * The audio element reported waiting.
         */
        waitingMs?: number;
        /**
         * The page first measured sound in the received audio, ahead of local muting.
         */
        soundMs?: number;
        /**
         * State of the silent track that keeps the phone's output running, when `soundMs` was measured: `playing`, or why it did not play: `paused`, `starting` or the name of the refusal.
         */
        silentTrack?: string;
        /**
         * Packets the receiver discarded since the previous report.
         */
        packetsDiscarded?: number;
      };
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
      type: "sound";
      clientGen: number;
      providerGen: number;
      playbackEpoch: number;
      off: boolean;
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
      type: "providerEvent";
      providerGen: number;
      eventType: string;
      providerEventId?: string;
      responseId?: string;
      delegationId?: string;
      status?: string;
      providerTiming?: TranscriptTiming;
    }
  | {
      type: "rtc.startup";
      providerGen: number;
      phase:
        | "provider_request"
        | "provider_authorized"
        | "provider_session_created"
        | "sideband_connecting"
        | "sideband_connected"
        | "session_started"
        | "instructions_appending"
        | "instructions_sent"
        | "instructions_acknowledged";
      parts?: number;
    }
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
      type: "transcript";
      providerGen: number;
      role: "user" | "assistant";
      text: string;
      providerEventId?: string;
      providerTiming?: TranscriptTiming;
      inputId?: string;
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
      /**
       * Tool round within a provider session when a response can contain multiple rounds.
       */
      toolRoundId?: string;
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
      /**
       * Stable provider event identifier when supplied.
       */
      evidenceId?: string;
      /**
       * Remaining provider session time reported by the provider.
       */
      remainingSeconds?: number;
      tokens?: LiveUsageTokens;
      inputTokens?: number;
      outputTokens?: number;
      totalTokens?: number;
      pricingGap?: "token_pricing_incomplete";
      /**
       * Conservative input to the existing spending limit. This is not a cost receipt.
       */
      limitEstimateUsd?: number;
      estimatedUsd?: number;
      priceVersion?: string;
      estimate: boolean;
      contextReading?: ContextReading;
      contextUsageRatio?: number;
      final?: true;
    }
  | {
      type: "closed";
      providerGen: number;
      reason: string;
      closeCode?: number;
      expiresAt?: number;
    }
  | {
      type: "error";
      providerGen: number;
      code: string;
      message: string;
      providerType?: string;
      providerStatus?: number | string;
      providerMessage?: string;
      injectionId?: string;
      responseId?: string;
      delegationId?: string;
    }
  | {
      type: "outputStarted" | "outputEnded" | "userActivity" | "outputActivity" | "rollover" | "paused" | "resumed";
      providerGen: number;
      observation: "observed" | "estimated" | "unknown";
    }
  | {
      type: "hostedToolResult";
      providerGen: number;
      id: string;
      name: string;
      source: string;
      text: string;
    }
  | {
      type: "rtc.offer_requested";
      providerGen: number;
      channel?: RtcEventChannel;
    }
  | {
      type: "rtc.command";
      providerGen: number;
      data?: string;
      toolResult?: ToolResultRef1;
    }
  | {
      type: "toolResultDelivery";
      providerGen: number;
      callId: string;
      resultId: string;
      outcome: "sent" | "held" | "offered" | "dropped";
    }
  | {
      type: "rtc.close_requested" | "rtc.disconnected";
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
      type: "voiceReplaced";
      providerGen: number;
      /**
       * The voice that the call uses.
       */
      voice: string;
      /**
       * The voice that the provider no longer offers.
       */
      replaced: string;
    }
  | {
      type: "sessionLimit";
      providerGen: number;
      reason: "time_limit" | "cost_limit";
    };
/**
 * The listed skill that a call loads, as it was described at that time.
 */
export type LoadedSkill = {name: string; summary: string};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalScope".
 */
export type ApprovalScope = "once" | "task" | "session";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentWorkingFolder".
 */
export type AgentWorkingFolder =
  | {
      selection: "resolved";
      workingFolder: string;
    }
  | {
      selection: "ambiguous";
      /**
       * @minItems 2
       */
      candidates: [string, string, ...string[]];
    };
/**
 * A sender's short, stable name for a subject, on one line.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Topic".
 */
export type Topic = string;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessagePriority".
 */
export type MessagePriority = "now" | "pause" | "silent";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageConflict".
 */
export type MessageConflict = Error | VoiceInactiveError;
/**
 * Whether an external notice is current at the time of this read, independent of delivery evidence.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "NoticeValidity".
 */
export type NoticeValidity = "current" | "superseded" | "withdrawn" | "expired";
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
  | "provider_expired"
  | "silence_timeout"
  | "cost_limit"
  | "tab_closed";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationFolderKey".
 */
export type ConversationFolderKey = number;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ProviderCredentialStatus".
 */
export type ProviderCredentialStatus =
  "no_reference" | "missing" | "unreadable" | "unverified" | "verified" | "rejected";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxKind".
 */
export type InboxKind = "notice" | "question" | "result" | "artifact";
/**
 * Personal owner preference, independent of delivery, validity, model access and replies. Unknown means the item predates read tracking.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxReadState".
 */
export type InboxReadState = "unknown" | "unread" | "read";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxItem".
 */
export type InboxItem = InboxArtifact | InboxNotice | InboxQuestion | InboxResult;
/**
 * Which side of the personal read preference a view shows. Unknown earlier items count as read, as in the unread count.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxReadFilter".
 */
export type InboxReadFilter = "unread" | "read";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilityTool".
 */
export type CapabilityTool = "read" | "glob" | "grep" | "web_fetch" | "write" | "edit" | "bash";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilitySkillTool".
 */
export type CapabilitySkillTool = "skills_list" | "skill_load";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CodingAgentKind".
 */
export type CodingAgentKind = "claude" | "codex" | "pi" | "opencode" | "goose" | "desk";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilitySearchSelection".
 */
export type CapabilitySearchSelection =
  | {
      mode: "off" | "hosted";
    }
  | {
      mode: "builtin";
      provider: string;
      base_url?: string;
      api_key?: string;
    };
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CodingAgentTokenChange".
 */
export type CodingAgentTokenChange =
  | {
      action: "create";
      sender: string;
      submit?: boolean;
    }
  | {
      action: "rotate" | "revoke";
      id: string;
    };
/**
 * A refused change, or a reused idempotency key.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactConflict".
 */
export type ArtifactConflict = Error | ArtifactRefusal;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SetupInput".
 */
export type SetupInput =
  | {
      provider: AdapterName;
      key: string;
      maxCostUsd?: number;
    }
  | {
      provider: AdapterName;
      useEnvironment: true;
      maxCostUsd?: number;
    };
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SetupIssue".
 */
export type SetupIssue =
  "adapter_missing" | "invalid_live_configuration" | "credential_missing" | "credential_store_unavailable";
/**
 * A ready catalog can contain zero suitable models. Availability does not establish inference access, capabilities or prices.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelCatalogStatus".
 */
export type ModelCatalogStatus = "ready" | "unavailable" | "unchecked";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EarconChoice".
 */
export type EarconChoice = "stock" | "profile" | "off";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpConnectionRevision".
 */
export type McpConnectionRevision = string;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpToolReload".
 */
export type McpToolReload =
  | {
      status: "ready";
      directUpdate: "unchanged" | "current-call" | "sent" | "next-call";
      tools: McpReloadedTool[];
      added: string[];
      removed: string[];
      updated: string[];
    }
  | {
      status: "announcement-required";
      command: string;
    }
  | {
      status: "failed" | "needs-auth" | "denied";
    };
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RuleFiles".
 */
export type RuleFiles = {
  path: string;
  kind: "global-rule" | "project-rule" | "skill";
  loaded: boolean;
}[];
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionId".
 */
export type DecisionId = string & {readonly __brand: "DecisionId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DocumentId".
 */
export type DocumentId = string & {readonly __brand: "DocumentId"};
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasItemId".
 */
export type CanvasItemId = string & {readonly __brand: "CanvasItemId"};
/**
 * A value that names one request. The same value never runs a request twice.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ClientRequestKey".
 */
export type ClientRequestKey = string;
/**
 * One entry of the event stream: of a conversation, or of the working folder itself.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "StreamEvent".
 */
export type StreamEvent = Event | FolderEvent;
/**
 * An item on the canvas: its number, its itm_ ID or the name of a fixed window (inbox, sessions).
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasItemRef".
 */
export type CanvasItemRef = number | string;
/**
 * The kind of screen that a place and size belong to.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasClass".
 */
export type CanvasClass = "desk" | "phone";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionForm".
 */
export type DecisionForm = "choice" | "multiple" | "fields" | "approval" | "action";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionState".
 */
export type DecisionState = "open" | "clarifying" | "submitted" | "answered" | "done" | "failed" | "closed";
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionCloseReason".
 */
export type DecisionCloseReason = "withdrawn" | "superseded" | "answered_elsewhere";
/**
 * A refused call, or a reused request key.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionConflict".
 */
export type DecisionConflict = Error | DecisionRefusal;
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DocumentState".
 */
export type DocumentState = "current" | "superseded" | "finished";

export interface RuntimeContracts {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BrowserDiagnostic".
 */
export interface BrowserDiagnostic {
  kind:
    | "pagehide"
    | "pageshow"
    | "visibilitychange"
    | "online"
    | "offline"
    | "audio_context"
    | "microphone"
    | "earcon"
    | "reconnect";
  at: string;
  persisted?: boolean;
  visibility?: "visible" | "hidden" | "prerender";
  online?: boolean;
  audioState?: "running" | "suspended" | "interrupted" | "closed";
  trackState?: "live" | "ended";
  muted?: boolean;
  name?: "dialing" | "ready" | "ended" | "lost" | "restored" | "standby" | "wake" | "working" | "done";
  outcome?: "started" | "ended" | "timed_out" | "skipped" | "loaded" | "load_failed";
  reason?:
    | "disabled"
    | "buffer_missing"
    | "context_not_running"
    | "socket_closed"
    | "offline"
    | "online"
    | "probe_failed"
    | "webrtc_failed"
    | "connect_attempt";
  /**
   * Wall time the audio clock did not render while a call sound played.
   */
  lostMs?: number;
  /**
   * Working tones that sounded during one wait. 0 when none could sound.
   */
  tones?: number;
  firstToneAt?: string;
  lastToneAt?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BrowserDiagnosticBatch".
 */
export interface BrowserDiagnosticBatch {
  id: string;
  sessionId: SessionId;
  clientGen: number;
  /**
   * @minItems 1
   * @maxItems 32
   */
  events: [BrowserDiagnostic, ...BrowserDiagnostic[]];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BrowserDiagnosticReceipt".
 */
export interface BrowserDiagnosticReceipt {
  accepted: number;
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
  /**
   * The sender's name for the subject.
   */
  topic?: Topic;
  /**
   * Text added to the task while it ran, oldest first, with what became of it.
   */
  followUps?: {time: string; outcome: "sending" | "accepted" | "rejected" | "unknown"; text: string}[];
  agent: string;
  title: string;
  /**
   * The configured ACP session path retained when the default is an alias of the task working directory.
   */
  sessionCwd?: string;
  executionRoute?: AgentExecutionRoute;
  /**
   * The working directory recorded for this local ACP task.
   */
  workingFolder?: string;
  finishedAt?: string;
  choice?: AgentModelChoice;
  ran?: AgentRunSettings;
  rejectionDetail?: AgentRejectionDetail;
  rejectionCode?: AgentRejectionCode;
  /**
   * Why the task did not start and what to do, such as which key is missing.
   */
  rejectionMessage?: string;
  /**
   * Images returned by the agent during this task, as TranscriptAttachment entries.
   */
  resultAttachments?: JsonValue[];
  /**
   * Set for a task that a session takes itself: when its waiting ends and which credential took it.
   */
  mailbox?: {sender: string; until?: string; takenBy?: string; turn?: string; background?: string[]};
  [k: string]:
    | JsonValue
    | Topic
    | {time: string; outcome: "sending" | "accepted" | "rejected" | "unknown"; text: string}[]
    | string
    | AgentExecutionRoute
    | AgentModelChoice
    | AgentRunSettings
    | AgentRejectionDetail
    | AgentRejectionCode
    | JsonValue[]
    | {sender: string; until?: string; takenBy?: string; turn?: string; background?: string[]}
    | undefined;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Message".
 */
export interface Message {
  id: MessageId;
  sessionId: SessionId;
  state: "queued" | "accepted" | "answered" | "superseded" | "withdrawn" | "expired";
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
  /**
   * Delivery stage: handed off to the model, accepted by the model, or interrupted.
   */
  state: "pending" | "accepted" | "interrupted";
  data: AttemptData;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AttemptData".
 */
export interface AttemptData {
  messageId: MessageId;
  /**
   * The call in which this attempt ran. Empty when no call had started.
   */
  callId: string;
  providerGen: number;
  playbackEpoch: number;
  createdAt: string;
  /**
   * The model accepted this attempt.
   */
  accepted?: boolean;
  /**
   * The output ran in this call without a confirmed interruption. It blocks a repeat in the same call.
   */
  spoken?: true;
  interruptionReason?: "speech" | "manual";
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
 * A text shown beside one conversation. At most one artifact of a conversation is open.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Artifact".
 */
export interface Artifact {
  id: ArtifactId;
  sessionId: SessionId;
  state: "open" | "closed";
  data: ArtifactData;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactData".
 */
export interface ArtifactData {
  /**
   * The sender's name for the subject.
   */
  topic?: Topic;
  title: string;
  text: string;
  file?: ArtifactFile;
  /**
   * Counts the versions of the text. Opening and closing keep it.
   */
  revision: number;
  changedBy: ArtifactAuthor;
  updatedAt: string;
  /**
   * The text before the last change. Undo restores it, one step only.
   */
  previous?: string;
  /**
   * Where the last change stands in the text.
   */
  lastEdits?: ArtifactRange[];
  /**
   * The newest version whose change was in sight on a screen. Without it the text was never shown. It says nothing about the read state of the inbox.
   */
  seenRevision?: number;
  /**
   * Where the text stands. Without it, at its top and the first step.
   */
  place?: {
    /**
     * When a sender last asked to be taken here. Each screen goes there once for each time. A tap of the user keeps it.
     */
    time?: string;
    /**
     * The step of the diagram on screen. A diagram with fewer steps shows its last.
     */
    step?: number;
    range?: ArtifactRange1;
  };
  /**
   * The last version that another sender wrote. The inbox shows it as unread until the user or the model has it. Changes by the user or the model keep it.
   */
  received?: {
    revision: number;
    sender: string;
    time: string;
  };
}
/**
 * Set for a file artifact. It cannot be changed.
 */
export interface ArtifactFile {
  id: AttachmentId;
  name: string;
  mediaType: string;
  size: number;
}
/**
 * Who wrote the current text.
 */
export interface ArtifactAuthor {
  kind: "model" | "user" | "client";
  name?: string;
}
/**
 * A part of a text, counted in UTF-16 code units. The end is not included.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactRange".
 */
export interface ArtifactRange {
  start: number;
  end: number;
}
/**
 * A part of a text, counted in UTF-16 code units. The end is not included.
 */
export interface ArtifactRange1 {
  start: number;
  end: number;
}
/**
 * Local MCP evidence. HTTP failures include request methods, a session ID hash and a redacted response excerpt. No endpoints, headers, raw session identifiers or credentials. State is cached client state, not a connectivity probe. Dispatch evidence is not remote delivery proof.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpObservation".
 */
export interface McpObservation {
  callId?: string;
  server: string;
  transport: string;
  previousState: string;
  state: string;
  phase: "connect" | "transport" | "catalog" | "call" | "task" | "authorization" | "shutdown";
  /**
   * Request method of a call or task observation. Set only when diagnostic context is enabled for the server.
   */
  method?: "tools/call" | "tasks/get" | "tasks/cancel";
  traceId?: string;
  spanId?: string;
  reason:
    | "backoff"
    | "connecting"
    | "connected"
    | "connection_closed"
    | "session_expired"
    | "server_unreachable"
    | "auth_required"
    | "timeout"
    | "unknown"
    | "protocol_error"
    | "catalog_requested"
    | "catalog_received"
    | "catalog_changed"
    | "dispatch_started"
    | "response_received"
    | "not_sent"
    | "cancelled"
    | "grant_changed"
    | "client_closed";
  delivery?: "not_sent" | "unknown" | "responded";
  errorClass?: "http" | "protocol" | "authorization" | "timeout" | "exception" | "unknown";
  code?: number;
  httpMethod?: string;
  rpcMethod?: string;
  sessionIdHash?: string;
  responseExcerpt?: string;
  /**
   * Set only for a status check made by the settings page or a saved-connection check. Such a check uses its own short-lived client, not the conversation's connection.
   */
  origin?: "probe";
}
/**
 * Metadata for a runtime.failure event. It contains no request, tool, or exception text.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RuntimeFailure".
 */
export interface RuntimeFailure {
  category: "internal" | "provider";
  /**
   * Occurrences of this category, class, and location in the session during the event's minute.
   */
  count?: number;
  errorClass: "schema" | "database" | "type_error" | "syntax_error" | "exception" | "unknown";
  location:
    | "api.request"
    | "api.audit"
    | "approval.background"
    | "setup.rollback"
    | "oauth.cleanup"
    | "server.lock_probe"
    | "runtime.record_failure"
    | "tool.execution"
    | "tool.journal"
    | "tool.dispatch"
    | "tool.progress"
    | "tool.result_delivery";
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
  activeVoiceTools?: ActiveVoiceTool[];
  typed?: TypedMessage[];
  artifact?: Artifact1;
  watermark: number;
  /**
   * Sequence of the latest inbox change visible in the session's folder. A client that reconnects may compare it with its last confirmed value. The bundled browser does not: it reads the inbox again on every new stream.
   */
  inboxVersion: number;
  /**
   * Sequence of the latest transcript change of the snapshot's conversation. A browser compares it with its last confirmed value and reads that conversation's history again when they differ.
   */
  historyVersion: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ActiveVoiceTool".
 */
export interface ActiveVoiceTool {
  id: CallId;
  name: string;
  startedAt: string;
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
   * Sent awaits the provider's context acknowledgement. Delivered means the Live input was accepted and does not guarantee a reply. Completed means the text model returned a complete answer. An output limit leaves the message interrupted with its partial response and finish reason.
   */
  state: "queued" | "running" | "sent" | "delivered" | "completed" | "interrupted" | "failed";
  error?: string;
  /**
   * The text model completion reason. Limit means the response is incomplete.
   */
  finish?: "stop" | "tools" | "limit";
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
  /**
   * IANA zone of the client, such as Europe/Berlin, for the local time that the model gets with this message. Omit it, or send an unknown name, to use the zone of the server. The stored message does not keep it.
   */
  timeZone?: string;
}
/**
 * A text shown beside one conversation. At most one artifact of a conversation is open.
 */
export interface Artifact1 {
  id: ArtifactId;
  sessionId: SessionId;
  state: "open" | "closed";
  data: ArtifactData;
}
/**
 * Server-only explicit opt-in. Restart to apply. Ambient OTEL variables never activate export.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TelemetryConfig".
 */
export interface TelemetryConfig {
  enabled?: boolean;
  /**
   * OTLP/HTTP base URL, without credentials, query or fragment. HTTPS, or HTTP on loopback only.
   */
  endpoint?: string;
  authorization?: SecretReference;
}
/**
 * Reference to the complete Authorization header. Resolved by the server secret store, separate from agent authentication.
 */
export interface SecretReference {
  store: string;
  name: string;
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
    telemetry?: TelemetryConfig;
    host?: string;
    port?: number;
    public_url?: string;
    /**
     * Browser audio WebSocket idle deadline in seconds. The server pings before this deadline. Defaults to 60. Zero disables the deadline and its pings.
     */
    audio_websocket_idle_seconds?: number;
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
      /**
       * Time before Live receives a pending result while the tool continues. Zero disables detachment. Defaults to 12000.
       */
      live_wait_ms?: number;
      /**
       * Time before Live reports tool progress. Zero disables progress. Defaults to 2000.
       */
      live_progress_ms?: number;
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
    /**
     * Title conversations with the text model of the voice provider. Defaults to true. False keeps the local title.
     */
    conversation_titles?: boolean;
    report?: ReportConfig;
    minimum_effect_guarantee?: EffectGuarantee;
    credentials?: {
      [k: string]: SecretReference1;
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
   * Maximum authorization requests per minute across the service. Defaults to 60. Zero disables this limit.
   */
  authorize_per_minute?: number;
  /**
   * Maximum registration requests per minute across the service. Defaults to 12. Zero disables this limit.
   */
  register_per_minute?: number;
  /**
   * Maximum token requests per minute across the service. Defaults to 60. Zero disables this limit.
   */
  token_per_minute?: number;
  /**
   * Maximum revocation requests per minute across the service. Defaults to 60. Zero disables this limit.
   */
  revoke_per_minute?: number;
  /**
   * Maximum pending registrations. Defaults to 64. Zero disables this limit.
   */
  pending_client_limit?: number;
  /**
   * Maximum confirmed registrations. Defaults to 512. Zero disables this limit.
   */
  confirmed_client_limit?: number;
  /**
   * Lifetime of an unused registration. Defaults to 300. Zero disables pending expiration.
   */
  pending_client_seconds?: number;
  /**
   * Idle lifetime of confirmed registrations. Defaults to 2592000. Zero disables idle expiration.
   */
  client_idle_seconds?: number;
  /**
   * Absolute lifetime of newly issued confidential client secrets. Defaults to zero, which issues secrets without an expiration.
   */
  client_secret_seconds?: number;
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
   * Wait for a provider user transcript by default. Local detector activity without one only ducks. None stops immediately at local speech onset.
   */
  stopConfirmation?: "transcript" | "none";
  /**
   * Mute hold after local speech ends or after a late transcript confirms speech, default 400 ms. A 20 ms floor lets the stop fade complete.
   */
  rtcSpeechEndReleaseMs?: number;
  /**
   * Window after local speech end in which a provider transcript can confirm a WebRTC stop, default 1200 ms.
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
  /**
   * Deliver notices and questions received between calls at the start of the next call in their conversation. Defaults to true. Off keeps them available on request. Internal results remain on request.
   */
  betweenCallMessagesSpoken?: boolean;
  /**
   * In a running call, say in one sentence at a pause what a running agent task has found. Defaults to true.
   */
  taskUpdatesSpoken?: boolean;
  options?: {
    [k: string]: JsonValue;
  };
  secrets?: {
    [k: string]: string;
  };
  [k: string]:
    | AdapterSettingValue
    | boolean
    | {
        [k: string]: JsonValue;
      }
    | {
        [k: string]: string;
      }
    | undefined;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RecoveryConfig".
 */
export interface RecoveryConfig {
  briefAfterSeconds?: number;
  /**
   * Close the upstream connection after this much time without a browser. Zero disables the local deadline (default).
   */
  graceSeconds?: number;
  /**
   * Seconds a call stays recoverable after its page signals that it is unloading, so a reload resumes it. The call ends when no browser returns in time. Zero turns this off: unloading ends the call at once. Default 20.
   */
  leaveSeconds?: number;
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
  provider: string;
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
  /**
   * Optional native skill roots to include alongside shared and OVH roots.
   */
  skill_sources?: NativeSkillSource[];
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
   * End a call after this many seconds without speech, typed input or model output. Defaults to 600. Zero disables it.
   */
  safetyCloseAfterSeconds?: number;
  /**
   * Maximum wall-clock duration of a call, including reconnections. Defaults to 7200. Zero disables it.
   */
  maxCallSeconds?: number;
  /**
   * Require activity within this many seconds or ongoing work for a planned provider handover. Zero disables this activity requirement.
   */
  reconnectActivitySeconds?: number;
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
  env_secrets?: AgentSecretReferences;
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
   * For a pull agent: how long a task may wait until a session takes it. Defaults to 24 hours; zero disables the deadline.
   */
  waitTimeoutMs?: number;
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
   * Text endpoint variant, when the adapter supports a choice.
   */
  api?: "responses" | "chat-completions";
  /**
   * Stream text by default. Set false for a single response body.
   */
  stream?: boolean;
  /**
   * Set false for a text-only model or endpoint. Omit to use provider support.
   */
  image_input?: boolean;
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
   * Response storage on supporting adapters. Omit to use the provider default.
   */
  store?: boolean;
  api_key?: string;
  secret_store?: string;
  /**
   * Override the reasoning mode on supporting adapters.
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
   * Override the thinking mode on supporting adapters.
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
 * Variables that only this agent process gets, each with a reference to the key store (secret:name) or to a server variable (env:NAME). Never a value.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSecretReferences".
 */
export interface AgentSecretReferences {
  [k: string]: string;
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
 * Conversation summaries run on the text model of the voice provider, with its API key.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SummaryConfig".
 */
export interface SummaryConfig {
  /**
   * Summarize conversations for later calls. Defaults to true.
   */
  enabled?: boolean;
  instructions?: string;
  debounceSeconds?: number;
  intervalSeconds?: number;
  /**
   * Cost limit for summaries and titles together. Omit for no limit. Zero sends no request.
   */
  maxUsdPerHour?: number;
  /**
   * Output limit of one summary. Omit for the provider default. With a cost limit, some providers then get a lower limit.
   */
  maxOutputTokens?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ReportConfig".
 */
export interface ReportConfig {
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
export interface SecretReference1 {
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
    telemetry?: TelemetryConfig;
    host: string;
    port: number;
    public_url?: string;
    /**
     * Browser audio WebSocket idle deadline in seconds. The server pings before this deadline. Defaults to 60. Zero disables the deadline and its pings.
     */
    audio_websocket_idle_seconds?: number;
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
      /**
       * Time before Live receives a pending result while the tool continues. Zero disables detachment. Defaults to 12000.
       */
      live_wait_ms?: number;
      /**
       * Time before Live reports tool progress. Zero disables progress. Defaults to 2000.
       */
      live_progress_ms?: number;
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
    /**
     * Title conversations with the text model of the voice provider. Defaults to true. False keeps the local title.
     */
    conversation_titles?: boolean;
    report?: ReportConfig;
    minimum_effect_guarantee?: EffectGuarantee;
    credentials?: {
      [k: string]: SecretReference1;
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
  /**
   * Send a W3C traceparent, the original call ID and the public conv_ ID of the owning conversation in params._meta of tools/call, tasks/get and tasks/cancel to this server. tools/call also carries references to the user's recent attachments and what the user last said or typed, verbatim.
   */
  diagnostic_context?: boolean;
  /**
   * Integration guarantee mapping tool names to their string idempotency argument. Identical arguments with the same nonempty key must never repeat an effect and must return the original task or stored result for at least 24 hours. Omit or use an empty map to disable acknowledgement recovery.
   */
  idempotency_keys?: {
    [k: string]: string;
  };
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
    modes: ["none" | "responses" | "native", ...("none" | "responses" | "native")[]];
    hostedTools: string[];
  };
  context: {
    injection: "unsupported" | "acknowledged" | "unacknowledged";
    /**
     * Whether the adapter enables native provider context compression.
     */
    compression?: boolean;
    windowTokens?: number;
    /**
     * Provider limit for the initial instructions field, when published separately.
     */
    instructionTokens?: number;
    appendTokens?: number;
  };
  resume: "supported" | "unsupported" | "unverified";
  fork?: "supported";
  usage: {
    unit: "none" | "seconds" | "tokens";
    reporting?: "delta" | "cumulative";
    pricing?: {
      source?: string;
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
  applies?: "next-call" | "next-response";
  optionsBy?: {
    key: string;
    options: {
      [k: string]: string[];
    };
    defaults?: {
      [k: string]: string;
    };
  };
  visibleWhen?: {
    key: string;
    value: string | number | boolean;
  };
  /**
   * @minItems 1
   */
  options?: [LiveSettingOption, ...LiveSettingOption[]];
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
 * One choice of a setting. A voice adds what its provider states about it.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettingOption".
 */
export interface LiveSettingOption {
  value: string;
  label: string;
  /**
   * Documented voice language as a BCP-47 tag. Omitted when unknown.
   */
  language?: string;
  /**
   * Documented regional influence. Omitted when unspecified.
   */
  accent?: string;
  /**
   * The provider's short description of a voice. Omitted when it gives none.
   */
  description?: string;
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
  toolMode: "none" | "responses" | "native";
  protocolRevision: string;
  /**
   * Whether the adapter takes and produces audio.
   */
  audio?: boolean;
  cancel?: "supported" | "unsupported" | "unverified";
  resume?: "supported" | "unsupported" | "unverified";
  contextLimit?: number;
  /**
   * Budget for startup instructions. For providers without a separate limit, use the known model context window.
   */
  instructionLimit?: number;
  /**
   * Whether the adapter enables native provider context compression.
   */
  contextCompression?: boolean;
  autoRollover?: "supported" | "unsupported" | "unverified";
  idleCapabilities?: IdleCapabilities;
  imageInput?: boolean;
  /**
   * Whether live context injection has a provider acknowledgement.
   */
  contextInjection?: "acknowledged" | "unacknowledged" | "unsupported";
  typedInput?: "acknowledged" | "text-model";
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
 * via the `definition` "LiveConnect".
 */
export interface LiveConnect {
  instructions: ProfileText;
  instructionOverflow?: ProfileText;
  history: HistoryItem[];
  providerGen: number;
  model?: string;
  language?: string;
  voice?: string;
  backendInstructions?: ProfileText;
  options?: {
    [k: string]: JsonValue;
  };
  tools?: LiveTool[];
  stateBrief?: ProfileText | ExternalEnvelope;
  hostedTools?: HostedTool[];
  idle?: IdleConfig;
  summaryBrief?: ExternalEnvelope;
  historyBoundary?: ProfileText;
  historyBrief?: ExternalEnvelope;
  /**
   * The line with the caller's local time, which the instructions hold too. A session that keeps older instructions, as a fork of a recording does, gets it appended.
   */
  callTime?: ProfileText;
  contextRenewalRatio?: number;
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
  /**
   * The absolute working directory pinned to this local ACP task.
   */
  workingFolder?: string;
  /**
   * The original configured ACP session path when it aliases the recorded task working directory.
   */
  sessionCwd?: string;
  choice?: AgentModelChoice1;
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
  /**
   * Who uploaded the file, when a session did.
   */
  sender?: string;
}
/**
 * The model and reasoning effort that a task named, in the caller's words.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentModelChoice".
 */
export interface AgentModelChoice1 {
  model?: string;
  effort?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentExecutionChoice".
 */
export interface AgentExecutionChoice {
  name: string;
  executionRoute: AgentExecutionRoute;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentAcceptance".
 */
export interface AgentAcceptance {
  state: "accepted";
  taskId: TaskId;
  executionRoute?: AgentExecutionRoute;
  startState?: "starting" | "confirmed" | "unconfirmed" | "queued";
  backendSessionId?: string;
  /**
   * The working directory recorded at local ACP task acceptance.
   */
  workingFolder?: string;
  taskGeneration?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillsListInput".
 */
export interface SkillsListInput {
  /**
   * Words for the task, in the language of the skill descriptions. Omit to list the names.
   */
  query?: string;
  /**
   * How many results to skip, such as nextOffset. Omit to start at the first one.
   */
  offset?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillLoadInput".
 */
export interface SkillLoadInput {
  /**
   * Skill name exactly as the skill list shows it.
   */
  name: string;
  /**
   * Relative resource path inside the skill, such as references/example.md. Omit to load SKILL.md.
   */
  resource?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskToolResultInput".
 */
export interface TaskToolResultInput {
  /**
   * Reference of one earlier result. Omit to list the result references.
   */
  id?: string;
  /**
   * Where to start, such as nextOffset. Counts characters, or result references without id. Omit to start at 0.
   */
  offset?: number;
  /**
   * Most characters to return, or most result references without id. Omit for 16000.
   */
  length?: number;
}
/**
 * Received, rendered, discarded and concealed counts are native receiver samples of the WebRTC track. Rendered is computed from jitter buffer counts and the page's pause, sound and stop state. Evidence never establishes human perception.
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
  concealed: number;
  evidence?: {
    /**
     * Receiver sample counts. Rendered and discarded estimate playout disposition from jitter-buffer emissions and the local playback state.
     */
    rtcSamples?: true;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "IceCandidateSummary".
 */
export interface IceCandidateSummary {
  kind: IceCandidateKind;
  protocol?: "udp" | "tcp";
  relayProtocol?: "udp" | "tcp" | "tls";
}
/**
 * Names a tool result without its content.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ToolResultRef".
 */
export interface ToolResultRef {
  /**
   * The call ID of the provider.
   */
  callId: string;
  /**
   * The ID of the result envelope: the call_ ID, pending:<callId> for the placeholder of a call that still runs, or approval:<call_ ID> for the receipt of a call that waits for approval.
   */
  resultId: string;
  /**
   * The provider generation that asked for the result.
   */
  providerGen: number;
}
/**
 * A data channel whose messages the page passes to the server and back, unchanged.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RtcEventChannel".
 */
export interface RtcEventChannel {
  label: string;
  /**
   * Separates the messages of an old peer from the current one.
   */
  connection: number;
  /**
   * A message containing this silences the remote audio.
   */
  mute: string;
  /**
   * A message containing this restores it.
   */
  unmute: string;
  /**
   * The page sends this before it gives up the peer.
   */
  farewell: string;
}
/**
 * Browser observation timed from the initial call gesture. Candidate metadata excludes addresses and credentials.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallStartMark".
 */
export interface CallStartMark {
  phase:
    | "click"
    | "microphone_opened"
    | "device_prepared"
    | "conversation_selected"
    | "socket_open"
    | "welcome"
    | "device_configured"
    | "detector_ready"
    | "earcons_ready"
    | "sdp_local"
    | "ice_gathered"
    | "offer_sent"
    | "answer_received"
    | "sdp_remote"
    | "ice_connected"
    | "peer_connected"
    | "peer_connect_timeout"
    | "ice_pair_selected"
    | "ice_first_candidate"
    | "provider_ready"
    | "ready_tone_started"
    | "ready_tone_skipped"
    | "ready_tone_ended";
  atMs: number;
  sinceClickMs: number;
  candidateKinds?: IceCandidateKind[];
  selectedPair?: {
    local: IceCandidateSummary;
    remote: IceCandidateSummary;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptTiming".
 */
export interface TranscriptTiming {
  startMs: number;
  endMs: number;
}
/**
 * Provider usage with a known model context limit. Independent of billing and local context estimates.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ContextReading".
 */
export interface ContextReading {
  source: "provider-measured" | "prompt-estimate";
  ratio: number;
  limit: number;
}
/**
 * Names a tool result without its content.
 */
export interface ToolResultRef1 {
  /**
   * The call ID of the provider.
   */
  callId: string;
  /**
   * The ID of the result envelope: the call_ ID, pending:<callId> for the placeholder of a call that still runs, or approval:<call_ ID> for the receipt of a call that waits for approval.
   */
  resultId: string;
  /**
   * The provider generation that asked for the result.
   */
  providerGen: number;
}
/**
 * What the caller is waiting for right now. active: the model works, so delegated thinking or a tool call of this voice call runs. waiting: work started in this call continues in the background and its answer is outstanding (agent task, remote MCP task or call moved to the background). Waits for the caller do not count, and both are false while the working sound is off.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioWork".
 */
export interface AudioWork {
  type: "work";
  active: boolean;
  waiting: boolean;
}
/**
 * The writing calls of one request of this voice call are confirmed as passed on: MCP tools without readOnlyHint true and tasks of own agents. Sent once when the request is finished, never for a later answer. The client plays the done sound.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioDone".
 */
export interface AudioDone {
  type: "done";
}
/**
 * Latest context reading for the logical provider session on the audio channel.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioContext".
 */
export interface AudioContext {
  type: "context";
  providerGen: number;
  adapter: string;
  model: string;
  receivedAt: string;
  reading: ContextReading;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioWelcome".
 */
export interface AudioWelcome {
  type: "welcome";
  diagnosticSessionId?: SessionId;
  startupTracing?: boolean;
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
  hearingCapture?: boolean;
}
/**
 * A request to press a call key in the browser that holds the call. The microphone can only be turned off this way.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioKey".
 */
export interface AudioKey {
  type: "key";
  action: "microphone_off" | "sound_off" | "sound_on";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AudioSignal".
 */
export interface AudioSignal {
  type: "connection";
  reason: string;
  /**
   * Local call notice shown to the caller.
   */
  message?: string;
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
  toolRoundId?: string;
  displayName?: string;
  skill?: LoadedSkill;
  name: string;
  source?: string;
  input: JsonValue;
  deferred?: true;
  startedAt?: string;
  result?: ExternalInput;
  /**
   * Images returned by this call, as TranscriptAttachment entries.
   */
  attachments?: JsonValue[];
  taskId?: TaskId;
  step?: number;
  index?: number;
  typedMessageId?: TypedMessageId;
  remoteTask?: {
    server: string;
    endpoint: string;
    account: string;
    tool: string;
    input?: JsonValue;
    state: "dispatching" | "working" | "input_required" | "completed" | "cancelled" | "failed" | "expired" | "unknown";
    taskId?: string;
    createdAt: string;
    retries?: number;
    waitingForAuth?: true;
    /**
     * When the state last changed. The pause between status checks grows from here.
     */
    changedAt?: string;
    /**
     * Status checks the server answered.
     */
    polls?: number;
    lastAnsweredAt?: string;
    pollIntervalMs?: number;
    nextPollAt?: string;
    expiresAt?: string | null;
    result?: JsonValue;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BashInput".
 */
export interface BashInput {
  /**
   * Shell command to run with bash in the server working folder, such as ls -la.
   */
  command: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ReadInput".
 */
export interface ReadInput {
  /**
   * File to read, relative to the working folder or absolute, such as notes/todo.md.
   */
  path: string;
  /**
   * Byte position to start at, such as nextOffset. Omit to start at 0.
   */
  offset?: number;
  /**
   * Most bytes to return. Omit for the largest page.
   */
  limit?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WriteInput".
 */
export interface WriteInput {
  /**
   * File to write, relative to the working folder or absolute.
   */
  path: string;
  /**
   * The whole new content of the file.
   */
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "EditInput".
 */
export interface EditInput {
  /**
   * File to change, relative to the working folder or absolute.
   */
  path: string;
  /**
   * Exact text to replace. It must occur exactly once in the file.
   */
  old: string;
  /**
   * Text that takes its place. An empty string removes the old text.
   */
  replacement: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GlobInput".
 */
export interface GlobInput {
  /**
   * Glob relative to the working folder, such as src/** /*.ts.
   */
  pattern: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "GrepInput".
 */
export interface GrepInput {
  /**
   * JavaScript regular expression, matched line by line.
   */
  pattern: string;
  /**
   * Which files to search, as a glob relative to the working folder, such as ** /*.md. Omit to search every file.
   */
  glob?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebFetchInput".
 */
export interface WebFetchInput {
  /**
   * Full address of a public page, such as https://example.com/page.
   */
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
  /**
   * Short ID of this choice, such as yes.
   */
  id: string;
  /**
   * Words shown for this choice.
   */
  label: string;
  /**
   * Sort of choice, such as answer. An answer grants no permission.
   */
  kind?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentLaunch".
 */
export interface AgentLaunch {
  agentId: AgentId;
  cwd: string;
  /**
   * The path passed to ACP session setup when the configured default is a verified alias of cwd.
   */
  sessionCwd?: string;
  /**
   * The original launch directory for configured sources and relative executables when a task pins its own cwd.
   */
  configuredCwd?: string;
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
  env_secrets?: AgentSecretReferences;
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
  /**
   * The sender's name for the subject.
   */
  topic?: Topic;
  followUps?: AgentFollowUp[];
  taskId: TaskId;
  state: AgentStatus;
  output: string;
  activity?: AgentActivity;
  outputTruncated?: boolean;
  agent?: string;
  executionRoute?: AgentExecutionRoute;
  title?: string;
  /**
   * The working directory recorded for this local ACP task.
   */
  workingFolder?: string;
  statusError?: string;
  /**
   * Active ACP silence warning duration. Absent when responsive; does not imply task termination.
   */
  silenceMs?: number;
  taskGeneration?: number;
  ran?: AgentRunSettings1;
  rejectionDetail?: AgentRejectionDetail1;
  rejectionCode?: AgentRejectionCode;
  /**
   * Why the task did not start and what to do, such as which key is missing.
   */
  rejectionMessage?: string;
  statusNotice?: string;
  usage?: BuiltinUsage;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentFollowUp".
 */
export interface AgentFollowUp {
  time: string;
  /**
   * accepted means that the agent took the text into its running work, not that it acted on it.
   */
  outcome: "sending" | "accepted" | "rejected" | "unknown";
  text: string;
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
  failureReason?: string;
  isSubagent: boolean;
  /**
   * A subagent of the task made this call.
   */
  nested?: boolean;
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
 * The model and reasoning effort that the agent reported last. 'not reported' when it reports none.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentRunSettings".
 */
export interface AgentRunSettings1 {
  model: string;
  effort: string;
  /**
   * The label the agent's list gives the model, when it differs from the ID.
   */
  modelName?: string;
}
/**
 * Why a task could not use its named model or effort. Nothing was sent to the agent.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentRejectionDetail".
 */
export interface AgentRejectionDetail1 {
  setting: "model" | "effort";
  /**
   * unsupported: the agent offers no such choice. unconfirmed: it reported another value after it was set.
   */
  reason: "unsupported" | "unavailable" | "ambiguous" | "unconfirmed";
  requested: string;
  /**
   * Offered values to ask the user about.
   *
   * @maxItems 5
   */
  candidates: string[];
  /**
   * Number of matching values when ambiguous, otherwise of offered values.
   */
  total: number;
  /**
   * The value the agent reported instead of the requested one.
   */
  reported?: string;
  /**
   * The value is the one saved in the settings for this agent. The task named none.
   */
  saved?: boolean;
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
  /**
   * The task waiting for this input. Ending the task closes the input.
   */
  taskId?: TaskId;
  /**
   * The verified task reference of an accepted back-channel question with its own reply lifetime.
   */
  relatedTaskId?: TaskId;
  backendGen?: number;
  /**
   * The working directory of the ACP task requesting permission.
   */
  workingFolder?: string;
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
  ran?: AgentRunSettings1;
  rejectionDetail?: AgentRejectionDetail1;
  rejectionCode?: AgentRejectionCode;
  /**
   * Why the task did not start and what to do, such as which key is missing.
   */
  rejectionMessage?: string;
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
  /**
   * Name of a configured agent, as agent_list shows it.
   */
  agent: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSubmitInput".
 */
export interface AgentSubmitInput {
  /**
   * Use the named agent. Omit for the agent selected in Settings.
   */
  agent?: string;
  /**
   * The work itself, complete and with the context the agent needs to do it.
   */
  prompt: string;
  /**
   * A new unique value for each new task, such as summarize-notes-1. Repeat it only to replay the same submission.
   */
  idempotency_key: string;
  /**
   * Uploaded attachment IDs from this conversation. At most 20 unique IDs. Omit to send none.
   */
  attachments?: string[];
  /**
   * A directory name from the known local folders or a specific path. Omit to use the configured ACP folder, or inherit the folder of the task being continued.
   */
  working_folder?: string;
  /**
   * Model for this task, in the user's words. Omit unless the user named one.
   */
  model?: string;
  /**
   * Reasoning effort for this task, such as low, medium or high. Omit unless the user named one.
   */
  effort?: string;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent. Omit for a new task.
   */
  resume_task_id?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentWorkingFolderInput".
 */
export interface AgentWorkingFolderInput {
  /**
   * Use the named agent. Omit for the agent selected in Settings.
   */
  agent?: string;
  /**
   * A directory name from the known local folders or a specific path. Omit to use the configured ACP folder, or inherit the folder of the task being continued.
   */
  working_folder?: string;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent. Omit for a new task.
   */
  resume_task_id?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTaskInput".
 */
export interface AgentTaskInput {
  /**
   * task_ ID of the task.
   */
  task_id: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTakeInput".
 */
export interface AgentTakeInput {
  /**
   * A stable identifier of this session. It is no secret and grants nothing.
   */
  holder: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTurnInput".
 */
export interface AgentTurnInput {
  /**
   * start when the session received input, end when its turn ends.
   */
  event: "start" | "end";
  /**
   * A stable identifier of this session. It is no secret and grants nothing.
   */
  holder: string;
  /**
   * Identifier of the current turn. A continued turn keeps it.
   */
  turn: string;
  /**
   * At start the input, at end the last reply of the session. Text that belongs to no task is discarded.
   */
  text: string;
  /**
   * Command that lets this session take tasks. Omit it except at start.
   */
  take?: string;
  /**
   * How input begins that the program writes itself. Omit it when the program writes none.
   */
  automatic?: string;
  /**
   * JSON list of the background work that still runs, each with an id. Omit it when the program reports none.
   */
  background?: string;
  /**
   * Hand a task over as additional context of this hook event. Omit it to block the stop with the task as reason.
   */
  context_event?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentTakeResult".
 */
export interface AgentTakeResult {
  task: TakenAgentTask | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TakenAgentTask".
 */
export interface TakenAgentTask {
  task_id: TaskId;
  agent: string;
  conversation_id: ConversationId;
  prompt: string;
  files: string[];
  topic?: Topic;
  created_at: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentReportInput".
 */
export interface AgentReportInput {
  /**
   * task_ ID of the taken task.
   */
  task_id: string;
  /**
   * A stable identifier of this session. It is no secret and grants nothing.
   */
  holder: string;
  /**
   * completed or failed only when that is certain, otherwise unknown.
   */
  outcome: "completed" | "failed" | "unknown";
  /**
   * The result, or why there is none. The user hears or reads it.
   */
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentReportResult".
 */
export interface AgentReportResult {
  task_id: TaskId;
  state: AgentStatus;
  output: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TypedApprovalModeInput".
 */
export interface TypedApprovalModeInput {
  /**
   * get reads the current mode. ask changes it at once. auto only prepares a confirmation that the user gives in the app.
   */
  mode: "get" | "ask" | "auto";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TaskFollowUpInput".
 */
export interface TaskFollowUpInput {
  /**
   * task_ ID of the running task to follow up.
   */
  id: string;
  /**
   * The follow-up in the user's own words.
   */
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AnswerInput".
 */
export interface AnswerInput {
  /**
   * req_ for an agent question, permission or confirmation. msg_ for a back-channel or inbox question. task_ for a follow-up to a running task.
   */
  id: string;
  /**
   * The caller's actual words for msg_ or req_, or the follow-up for task_. Omit when option_id or decline alone answers a req_.
   */
  text?: string;
  /**
   * req_ only: the exact option ID the caller chose. Omit unless req_ offers options.
   */
  option_id?: string;
  /**
   * req_ approval only: the scope the caller chose after hearing the concrete action and target. Omit to mean once.
   */
  scope?: "once" | "task" | "session";
  /**
   * req_ only: true declines the request with its genuine single-use rejection. Omit unless declining.
   */
  decline?: boolean;
  /**
   * req_ only: JSON object matching the pending form schema, written as text, such as {"name":"Ada"}. Omit unless req_ asks for a form.
   */
  content_json?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RecallInput".
 */
export interface RecallInput {
  /**
   * Three to five search words for the subject, in the language it was talked about. Add synonyms and compound words, such as Messestand, Messe, Stand, Ausstellung. Single words, not a sentence.
   */
  words: string[];
  /**
   * First day to search, as YYYY-MM-DD. Omit when the caller named no time.
   */
  from?: string;
  /**
   * Last day to search, as YYYY-MM-DD, included. Omit when the caller named no time.
   */
  to?: string;
  /**
   * nextOffset of the previous result, for more sections. Omit for the first page.
   */
  offset?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "StatusInput".
 */
export interface StatusInput {
  /**
   * task_, call_, msg_ or a resultId. Omit to list what is open.
   */
  id?: string;
  /**
   * Without id: omit to list everything open, unread lists only unread items of other conversations, history, notices and notice_history read the project inbox. With a task id: acp reads the full ACP session stream as newline-delimited JSON. Omit otherwise.
   */
  view?: "unread" | "history" | "notices" | "notice_history" | "acp";
  /**
   * Start of the page: list position without id, character position of the text with id. Omit to start at zero.
   */
  offset?: number;
  /**
   * Notice topic to filter by, such as location. Omit to discover all notices and for every other view.
   */
  topic?: string;
  /**
   * Pass nextCursor of the previous unread page unchanged for the next page. Omit for the first page.
   */
  cursor?: {
    /**
     * resultsBefore of nextCursor, unchanged.
     */
    resultsBefore: number | null;
    /**
     * questionsBefore of nextCursor, unchanged.
     */
    questionsBefore: {
      /**
       * time from that questionsBefore.
       */
      time: string;
      /**
       * id from that questionsBefore.
       */
      id: string;
    } | null;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveVoiceSelection".
 */
export interface LiveVoiceSelection {
  adapter: AdapterName;
  model?: string;
}
/**
 * The current operator's call, including an audio client that can still reconnect.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallStatus".
 */
export interface CallStatus {
  call: {
    /**
     * Opaque identifier for this call. Stays the same across reconnects.
     */
    id: string;
    conversationId: ConversationId;
    title: string;
    titleSource?: "manual" | "model";
    state: "connecting" | "ready" | "idle" | "disconnected";
    voice?: LiveVoiceSelection1;
    /**
     * Seconds since the first audio handshake, including time spent reconnecting.
     */
    durationSeconds: number;
    /**
     * Time left to reclaim the call after its browser unloaded. Omitted for other disconnects.
     */
    reloadRemainingMs?: number;
    /**
     * Device family when explicitly identified by the browser.
     */
    device?: "iPhone" | "iPad" | "Android";
  } | null;
}
/**
 * Connection selected for this call. The call state indicates whether it is ready.
 */
export interface LiveVoiceSelection1 {
  adapter: AdapterName;
  model?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallControlInput".
 */
export interface CallControlInput {
  /**
   * What to do with the running call.
   */
  action: "hang_up" | "microphone_off" | "sound_off" | "sound_on" | "task_updates_off" | "task_updates_on";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallControlResult".
 */
export interface CallControlResult {
  /**
   * False without a running call, or for a key without an attached browser. For a key, true means it was sent to the browser, not that the browser confirmed it. Task updates need a running call only.
   */
  accepted: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallEnd".
 */
export interface CallEnd {
  /**
   * Whether a running call was ended.
   */
  ended: boolean;
}
/**
 * Voice client presence in the conversation resolved for this caller.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "VoiceStatus".
 */
export interface VoiceStatus {
  active: boolean;
  state: "inactive" | "connecting" | "idle" | "ready";
  /**
   * When the current continuous client attachment began. Omitted while inactive.
   */
  since?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "VoiceStatusInput".
 */
export interface VoiceStatusInput {
  /**
   * Your open task, to ask about its conversation. Omit without one.
   */
  task_id?: TaskId;
  /**
   * Conversation to check. Omit to use the one resolved for you.
   */
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "VoiceInactiveError".
 */
export interface VoiceInactiveError {
  error: string;
  code: "voice_inactive";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebhookNoticeInput".
 */
export interface WebhookNoticeInput {
  /**
   * Event identifier used for retries by this authenticated source.
   */
  event_id: string;
  /**
   * External text stored as a silent notice.
   */
  text: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebhookNoticeReceipt".
 */
export interface WebhookNoticeReceipt {
  /**
   * The stored notice. This receipt only confirms storage.
   */
  message_id: MessageId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "NotifyInput".
 */
export interface NotifyInput {
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for every message about that subject. It is shown above the message. Omit without one.
   */
  topic?: Topic;
  /**
   * One sentence that says what this is about and what was decided last, on one line, such as 'We are picking the tiles; the grey floor tiles are already ordered.' It is shown before the message, so do not repeat it there. Omit without one.
   */
  context?: string;
  text: string;
  priority: MessagePriority;
  sender: string;
  key?: string;
  idempotency_key?: string;
  /**
   * Notice validity in seconds from first acceptance. If omitted, the notice has no time limit.
   */
  expires_in?: number;
  /**
   * Require an attached voice client in the destination conversation when accepting this message.
   */
  only_if_active?: boolean;
  /**
   * Files of the destination conversation to show with the notice. text describes them.
   *
   * @minItems 1
   * @maxItems 10
   */
  files?:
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
      ];
  task_id?: TaskId;
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AskInput".
 */
export interface AskInput {
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for every message about that subject. It is shown above the message. Omit without one.
   */
  topic?: Topic;
  /**
   * One sentence that says what this is about and what was decided last, on one line, such as 'We are picking the tiles; the grey floor tiles are already ordered.' It is shown before the message, so do not repeat it there. Omit without one.
   */
  context?: string;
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
  /**
   * Require an attached voice client in the destination conversation when accepting this message.
   */
  only_if_active?: boolean;
  task_id?: TaskId;
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageData".
 */
export interface MessageData {
  /**
   * The sender's name for the subject.
   */
  topic?: Topic;
  /**
   * The sender's sentence about where the subject stands.
   */
  context?: string;
  type: "notify" | "ask";
  /**
   * Accepted from an authenticated sender without a task ID. Receipt only queues it.
   */
  standalone?: true;
  /**
   * This message expires if its voice call ends before delivery.
   */
  only_if_active?: true;
  /**
   * The call ended with delivery uncertain. This message will not be delivered again.
   */
  callEnded?: true;
  /**
   * The call in which a spoken message was created or explicitly resumed. Absent before the first call.
   */
  callId?: string;
  /**
   * An external message received after hangup or connection loss. It may also enter the next call when between-call delivery is enabled.
   */
  betweenCalls?: true;
  /**
   * The last attempt before the caller asked to hear deferred items. Earlier attempts no longer count.
   */
  resumedAfter?: AttemptId;
  /**
   * The files of a notice, as their conversation held them on acceptance.
   */
  files?: UploadedFile[];
  sender: string;
  principal: string;
  /**
   * Conversation-scoped source recorded by the server on authenticated acceptance. Omitted when unverified. Grants no authority.
   */
  sourceRef?: string;
  priority: MessagePriority;
  text: string;
  createdAt: string;
  key?: string;
  expiresAt?: string;
  noticeInvalidation?: {
    reason: "superseded" | "withdrawn";
    at: string;
  };
  requestId?: RequestId;
  /**
   * The task whose ownership was verified when accepting the message.
   */
  taskId?: TaskId;
  answer?: RequestAnswer;
  originId?: string;
  /**
   * The caller set this item aside. It will be offered again only at the caller's request.
   */
  deferred?: true;
  idempotency_key?: string;
  requestedPriority?: MessagePriority;
  options?: AgentOption[];
  updatedAt?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "UploadedFile".
 */
export interface UploadedFile {
  file_id: AttachmentId;
  name: string;
  media_type: string;
  size: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageView".
 */
export interface MessageView {
  message: Message;
  details: MessageData;
  validity?: NoticeValidity;
  attempts: Attempt[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageLookup".
 */
export interface MessageLookup {
  /**
   * msg_ ID that notify or ask returned.
   */
  message_id: MessageId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "MessageDeferInput".
 */
export interface MessageDeferInput {
  /**
   * Exact messageId from the back channel, or null only if the caller asks to defer all open back-channel items.
   */
  msg_id: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DeliveryReceipt".
 */
export interface DeliveryReceipt {
  /**
   * accepted: the model took the item. ended: the output is over. interrupted: it was cut off.
   */
  outcome: "accepted" | "ended" | "interrupted";
  interruptionReason?: "speech" | "manual";
  /**
   * An unconfirmed interruption: the output may have run, so the item is not repeated in this call.
   */
  spoken?: true;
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
 * via the `definition` "McpDiscoverInput".
 */
export interface McpDiscoverInput {
  /**
   * Several words that name the thing and the action, such as calendar create event. Use the language of the tool names and descriptions, mostly English: translate the words of the caller when the conversation is in another language. An exact tool name finds that tool first. An empty string lists names without arguments.
   */
  query: string;
  /**
   * Server name exactly as mcp_discover lists it. Omit to search every server.
   */
  server?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpTaskCancelInput".
 */
export interface McpTaskCancelInput {
  /**
   * call_ ID of the open MCP task.
   */
  call_id: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpServerInput".
 */
export interface McpServerInput {
  /**
   * Server name exactly as mcp_discover lists it.
   */
  server: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpContextInput".
 */
export interface McpContextInput {
  /**
   * Server name exactly as mcp_discover lists it.
   */
  server: string;
  /**
   * resources, templates or prompts list them. resource reads one resource and prompt reads one prompt. subscribe and unsubscribe watch a resource.
   */
  action: "resources" | "templates" | "resource" | "prompts" | "prompt" | "subscribe" | "unsubscribe";
  /**
   * For a list: nextCursor of the last page. Omit for the first page and for other actions.
   */
  cursor?: string;
  /**
   * Resource URI for resource, subscribe and unsubscribe, or prompt name for prompt. Omit for lists.
   */
  target?: string;
  /**
   * For prompt: its arguments as one JSON object with string values, written as text, such as {"language":"en"}. Omit otherwise.
   */
  arguments?: string;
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
  /**
   * Qualified tool name exactly as mcp_discover shows it, such as notes__save. Never invent or shorten a name.
   */
  name: string;
  /**
   * The arguments of that tool as one JSON object written as text, such as {"title":"Groceries"}, or {} when it takes none. Do not wrap it in another object or encode it twice.
   */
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
 * via the `definition` "ConversationFolderName".
 */
export interface ConversationFolderName {
  name: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationFolder".
 */
export interface ConversationFolder {
  id: ConversationFolderKey;
  name: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationFolderPage".
 */
export interface ConversationFolderPage {
  /**
   * @maxItems 100
   */
  folders: ConversationFolder[];
  nextCursor?: ConversationFolderKey;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationFolderMove".
 */
export interface ConversationFolderMove {
  folderId: ConversationFolderKey | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Conversation".
 */
export interface Conversation {
  id: ConversationId;
  sessionId: SessionId;
  title: string;
  /**
   * Present for durable titles. Omitted for the local transcript title.
   */
  titleSource?: "manual" | "model";
  conversationFolder?: ConversationFolder1;
  /**
   * True when pinned. Omitted otherwise.
   */
  pinned?: boolean;
  /**
   * True when archived. Omitted otherwise.
   */
  archived?: boolean;
  createdAt: string;
  lastActivityAt: string;
}
/**
 * Optional grouping label within the working folder. Has no effect on work or access.
 */
export interface ConversationFolder1 {
  id: ConversationFolderKey;
  name: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationOrganization".
 */
export interface ConversationOrganization {
  pinned?: boolean;
  archived?: boolean;
}
/**
 * At least one of model and reasoningEffort is required. The server rejects an empty object.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationTextModelInput".
 */
export interface ConversationTextModelInput {
  /**
   * Conversation-only text model. Null restores the current profile default. Omit it to leave the model unchanged.
   */
  model?: string | null;
  /**
   * Conversation-only reasoning effort for typed replies. Null restores the profile default and omits the provider field when none is configured. Omit it to leave the effort unchanged. A model change that does not support the saved effort clears it.
   */
  reasoningEffort?: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationTextModelSettings".
 */
export interface ConversationTextModelSettings {
  model?: string;
  defaultModel?: string;
  override?: string;
  /**
   * Reasoning efforts the effective model supports on this connection. Absent or empty means the connection offers no choice.
   */
  efforts?: string[];
  /**
   * Effective reasoning effort. Absent means the provider default applies.
   */
  effort?: string;
  /**
   * Reasoning effort used without a conversation choice. Absent means the provider default applies.
   */
  defaultEffort?: string;
  /**
   * Conversation reasoning effort choice, if any.
   */
  reasoningEffort?: string;
  selectable: boolean;
  problem?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationRename".
 */
export interface ConversationRename {
  title: string;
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
  /**
   * Ask the model for JSON that follows this schema.
   */
  output?: {
    name: string;
    schema: JsonValue;
  };
  summary?: ExternalEnvelope;
  compact?: boolean;
  attachments?: AttachmentContent[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretSlotStatus".
 */
export interface SecretSlotStatus {
  reference: string;
  name: string;
  store: string;
  set: boolean;
  /**
   * Whether this request may replace the key with POST /settings/secrets.
   */
  writable: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ProviderCredential".
 */
export interface ProviderCredential {
  reference: string;
  provider: string;
  use: string;
  slot: string;
  source?: string;
  name?: string;
  status: ProviderCredentialStatus;
  shared: string[];
  writable: boolean;
  separateKey: boolean;
  writeTarget: string;
  catalogCheck: boolean;
  keyUrl?: string;
  /**
   * The configured agent that gets this key in its environment. The slot is the variable.
   */
  agent?: string;
  /**
   * Whether this request may delete the key with DELETE /v1/settings/secrets.
   */
  removable?: boolean;
  /**
   * A variable that the agent can use but that nothing configures yet.
   */
  optional?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ProviderCredentialCheckInput".
 */
export interface ProviderCredentialCheckInput {
  reference: string;
  target: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ProviderCredentialCheck".
 */
export interface ProviderCredentialCheck {
  status: "verified" | "rejected" | "inconclusive" | "missing" | "unreadable" | "forbidden";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretSlotList".
 */
export interface SecretSlotList {
  keys: SecretSlotStatus[];
  providers?: ProviderCredential[];
  /**
   * Whether this request may name a new variable for the key of an agent.
   */
  customVariables?: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretWrite".
 */
export interface SecretWrite {
  reference: string;
  target?: string;
  separate?: "true";
  value: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SecretRemoval".
 */
export interface SecretRemoval {
  reference: string;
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
 * via the `definition` "InboxReadInput".
 */
export interface InboxReadInput {
  view: "recap" | "history" | "shared_notices" | "notice_history";
  /**
   * Pass recap.nextCursor unchanged for the next unread page.
   */
  cursor?: {
    resultsBefore: number | null;
    questionsBefore: {
      time: string;
      id: string;
    } | null;
  } | null;
  offset: number | null;
  /**
   * Exact inbox item ID for its detail, or null to list.
   */
  id: string | null;
  /**
   * Optional notice topic filter, such as location. Use null to discover notices without requiring sender tags, and for recap and history.
   */
  topic: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationUpdatesInput".
 */
export interface ConversationUpdatesInput {
  /**
   * Which list to read.
   */
  view: "overview" | "results" | "history" | "questions" | "notices" | "notice_history";
  /**
   * Start of the list page: 0 first, then nextOffset. Omit to start at 0.
   */
  offset?: number;
  /**
   * A question or notice ID for its full text. Omit to list.
   */
  id?: string;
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
  /**
   * task_ ID of the task.
   */
  task_id: string;
  /**
   * Character position to start at. Omit to start at 0.
   */
  offset?: number | null;
  /**
   * Page length in characters. Omit for 16000.
   */
  length?: number | null;
  /**
   * text reads the result text, acp the full ACP session stream as newline-delimited JSON. Offsets are independent for each view. Omit for text.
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
  /**
   * resultId of the saved HTTP response.
   */
  result_id: string;
  /**
   * Character position to start at, such as nextOffset. Omit to start at 0.
   */
  offset?: number;
  /**
   * Most characters to return. Omit for a full page.
   */
  length?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "WebSearchInput".
 */
export interface WebSearchInput {
  /**
   * Search words, such as bun release notes.
   */
  query: string;
  /**
   * Number of results. Omit for the default.
   */
  count?: number;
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
  /**
   * Reported for local attachments when the conversation view checks file availability.
   */
  availability?: "available" | "missing";
  /**
   * Why this local attachment could not be checked. Forbidden means access was denied. Unavailable means the storage check failed for another reason.
   */
  availabilityIssue?: "forbidden" | "unavailable";
  /**
   * Why a returned image was not stored. The entry then has no file behind it.
   */
  problem?: string;
}
/**
 * The listed skill that a call loads, as it was described at that time.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LoadedSkill".
 */
export interface LoadedSkill1 {
  name: string;
  summary: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptToolEvent".
 */
export interface TranscriptToolEvent {
  kind: "tool_call" | "tool_result" | "task_reply" | "agent_call" | "agent_result";
  source?: string;
  /**
   * Who answered, as the server reports it. A name only, which grants nothing.
   */
  sender?: string;
  tool: string;
  title?: string;
  /**
   * The working directory recorded for this local ACP task.
   */
  workingFolder?: string;
  executionRoute?: AgentExecutionRoute;
  displayName?: string;
  toolRoundId?: string;
  skill?: LoadedSkill1;
  /**
   * The artifact this call opened.
   */
  artifactId?: ArtifactId;
  /**
   * The text of this entry was deleted. Nothing opens it.
   */
  artifactDeleted?: true;
  /**
   * What was deleted was a file.
   */
  fileDeleted?: true;
  callId?: CallId;
  state:
    | "running"
    | "waiting_reply"
    | "completed"
    | "failed"
    | "cancelled"
    | "expired"
    | "denied"
    | "unknown"
    | "input_required";
  detail?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptInput".
 */
export interface TranscriptInput {
  /**
   * The sender's name for the subject of a message from outside.
   */
  topic?: Topic;
  /**
   * The sender's sentence about where that subject stands.
   */
  context?: string;
  kind?: "input_request" | "task_notice";
  toolEvent?: TranscriptToolEvent;
  toolDelivery?: true;
  requestId?: RequestId;
  role: "user" | "assistant" | "agent";
  text: string;
  origin: "voice" | "typed" | "agent";
  hearing: "received" | "uncertain" | "heard" | "played" | "interrupted";
  /**
   * Who sent this message. Set only for a message from outside the runtime.
   */
  sender?: string;
  attachments?: TranscriptAttachment[];
  taskId?: TaskId;
  messageId?: MessageId;
  typedMessageId?: TypedMessageId;
  providerTiming?: TranscriptTiming;
  inputId?: string;
  responseId?: string;
  providerGen?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "TranscriptEntry".
 */
export interface TranscriptEntry {
  /**
   * The sender's name for the subject of a message from outside.
   */
  topic?: Topic;
  /**
   * The sender's sentence about where that subject stands.
   */
  context?: string;
  sequence: number;
  conversationId: ConversationId;
  time: string;
  kind?: "input_request" | "task_notice";
  toolEvent?: TranscriptToolEvent;
  toolDelivery?: true;
  requestId?: RequestId;
  role: "user" | "assistant" | "agent";
  text: string;
  origin: "voice" | "typed" | "agent";
  hearing: "received" | "uncertain" | "heard" | "played" | "interrupted";
  /**
   * Who sent this message. Set only for a message from outside the runtime.
   */
  sender?: string;
  attachments?: TranscriptAttachment[];
  taskId?: TaskId;
  messageId?: MessageId;
  typedMessageId?: TypedMessageId;
  providerTiming?: TranscriptTiming;
  inputId?: string;
  responseId?: string;
  providerGen?: number;
}
/**
 * Optional request metadata that Open Voice Harness adds to an MCP request. Each key is sent only when its own switch is on for the server.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpToolRequestMeta".
 */
export interface McpToolRequestMeta {
  /**
   * W3C Trace Context, version 00, one new span ID for every request attempt.
   */
  traceparent?: string;
  /**
   * The original call_ ID, stable across tools/call, tasks/get and tasks/cancel.
   */
  "io.github.oborchers.open-voice-harness/operationId"?: string;
  /**
   * The public conv_ ID of the conversation that owns the call. It is stable across tools/call, tasks/get and tasks/cancel and carries no title or text.
   */
  "io.github.oborchers.open-voice-harness/conversationId"?: string;
  /**
   * References to attachments shared during the current voice call, or since the model's last answer outside a voice call, then to files of the conversation that the call arguments name by their ID. At most 10, the newest and the named ones are kept. Only tools/call carries them. Never file content.
   *
   * @minItems 1
   * @maxItems 10
   */
  "io.github.oborchers.open-voice-harness/attachments"?:
    | [ForwardedAttachment]
    | [ForwardedAttachment, ForwardedAttachment]
    | [ForwardedAttachment, ForwardedAttachment, ForwardedAttachment]
    | [ForwardedAttachment, ForwardedAttachment, ForwardedAttachment, ForwardedAttachment]
    | [ForwardedAttachment, ForwardedAttachment, ForwardedAttachment, ForwardedAttachment, ForwardedAttachment]
    | [
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment
      ]
    | [
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment
      ]
    | [
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment
      ]
    | [
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment
      ]
    | [
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment,
        ForwardedAttachment
      ];
  /**
   * What the user of the owning conversation last said or typed, oldest first, verbatim from the transcript. At most 10 contributions and 4000 characters together. Empty when there is none. Never text of a model, a session, a message or a tool. Only tools/call carries it.
   *
   * @maxItems 10
   */
  "io.github.oborchers.open-voice-harness/callerWords"?:
    | []
    | [CallerWord]
    | [CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord, CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord]
    | [CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord, CallerWord]
    | [
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord,
        CallerWord
      ];
  [k: string]: unknown;
}
/**
 * One local attachment of the owning conversation, named by reference. The file is a regular file below the attachment directory of the configured OVH home.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ForwardedAttachment".
 */
export interface ForwardedAttachment {
  id: AttachmentId;
  name: string;
  mediaType: string;
  size: number;
  /**
   * Absolute path of the stored file.
   */
  path: string;
}
/**
 * One contribution of the user. Fragments of a spoken turn are joined as the shown conversation joins them.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallerWord".
 */
export interface CallerWord {
  /**
   * When the contribution began.
   */
  time: string;
  source: "voice" | "typed";
  text: string;
  /**
   * The start of the text is cut because of the character limit.
   */
  truncated?: true;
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
 * via the `definition` "InboxOrigin".
 */
export interface InboxOrigin {
  conversationId: ConversationId;
  title: string;
  /**
   * True when the origin has neither a saved title nor a local opening title. Operator display metadata only.
   */
  untitled?: boolean;
  createdAt: string;
  sequence?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxNotice".
 */
export interface InboxNotice {
  topic?: Topic;
  context?: string;
  readState?: InboxReadState;
  readRevision?: number;
  kind: "notice";
  id: MessageId;
  origin: InboxOrigin;
  source: string;
  time: string;
  preview: string;
  sourceRef?: string;
  expiresAt?: string;
  taskId?: TaskId;
  taskTitle?: string;
  delivery: "queued" | "handed_off" | "accepted";
  validity: NoticeValidity;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxQuestion".
 */
export interface InboxQuestion {
  topic?: Topic;
  context?: string;
  readState?: InboxReadState;
  readRevision?: number;
  kind: "question";
  id: MessageId;
  origin: InboxOrigin;
  source: string;
  time: string;
  preview: string;
  sourceRef?: string;
  expiresAt?: string;
  taskId?: TaskId;
  taskTitle?: string;
  delivery: "queued" | "handed_off" | "accepted";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxResult".
 */
export interface InboxResult {
  /**
   * The topic of the task.
   */
  topic?: Topic;
  readState?: InboxReadState;
  readRevision?: number;
  kind: "result";
  id: TaskId | CallId;
  origin: InboxOrigin;
  source: string;
  time: string;
  preview: string;
  state: "completed" | "cancelled" | "failed" | "unknown";
  subject: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxArtifact".
 */
export interface InboxArtifact {
  /**
   * The sender's name for the subject.
   */
  topic?: Topic;
  readState?: InboxReadState;
  /**
   * The last version of the text that another sender wrote.
   */
  readRevision?: number;
  kind: "artifact";
  id: ArtifactId;
  origin: InboxOrigin;
  source: string;
  time: string;
  preview: string;
  subject: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxPage".
 */
export interface InboxPage {
  items: InboxItem[];
  nextCursor?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxDetail".
 */
export interface InboxDetail {
  item: InboxItem;
  text: string;
  optionLabels?: string[];
  /**
   * The files of a notice.
   */
  files?: TranscriptAttachment[];
  nextOffset?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxReadChange".
 */
export interface InboxReadChange {
  readState: "read" | "unread";
  /**
   * Content revision. Zero for messages, the exact outcome transcript sequence for results.
   */
  readRevision: number;
}
/**
 * One inbox entry at the content revision that was on screen.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxVersion".
 */
export interface InboxVersion {
  id: MessageId | TaskId | CallId | ArtifactId;
  /**
   * Content revision, as the entry named it.
   */
  readRevision: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxSeenReport".
 */
export interface InboxSeenReport {
  /**
   * @minItems 1
   * @maxItems 50
   */
  items: [InboxVersion, ...InboxVersion[]];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxSeen".
 */
export interface InboxSeen {
  /**
   * How the reported entries stand now. Unknown entries and older revisions are left out.
   */
  items: InboxItem[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxCount".
 */
export interface InboxCount {
  unread: number;
  /**
   * Entries a view filtered with readState read lists in full, earlier entries with unknown status included.
   */
  read: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxStatus".
 */
export interface InboxStatus {
  /**
   * New unread visible entries across all categories and pages of this working folder. Unknown pre-upgrade entries are excluded. Equals the sum of the unread counts.
   */
  unreadCount: number;
  /**
   * Entries per category, split with the same rule as the readState filter of GET /v1/inbox.
   */
  counts: {
    notice: InboxCount;
    question: InboxCount;
    result: InboxCount;
    artifact: InboxCount;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InboxHidden".
 */
export interface InboxHidden {
  id: MessageId;
  hidden: true;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationSearchHit".
 */
export interface ConversationSearchHit {
  conversation: Conversation;
  kind: "title" | "voice" | "typed";
  time: string;
  /**
   * First saved entry of the visible contribution. Omitted for title matches.
   */
  sequence?: number;
  /**
   * Opening contribution context for a title match.
   */
  preview?: string;
  snippet: {
    before: string;
    match: string;
    after: string;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationSearchPage".
 */
export interface ConversationSearchPage {
  /**
   * @maxItems 100
   */
  hits: ConversationSearchHit[];
  nextCursor?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationView".
 */
export interface ConversationView {
  conversation: Conversation;
  entries: TranscriptEntry[];
  artifact?: Artifact2;
  /**
   * Present while newer entries exist. Pass it as cursor to read them.
   */
  nextCursor?: number;
  /**
   * Present on a before, around or latest read while older entries exist. Pass it as before to read them.
   */
  previousCursor?: number;
}
/**
 * A text shown beside one conversation. At most one artifact of a conversation is open.
 */
export interface Artifact2 {
  id: ArtifactId;
  sessionId: SessionId;
  state: "open" | "closed";
  data: ArtifactData;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationUsageGroup".
 */
export interface ConversationUsageGroup {
  source: string;
  payer: "operator" | "external" | "unknown";
  executionRoute: AgentExecutionRoute;
  provider?: string;
  model?: string;
  priceVersion?: string;
  priceSource?: string;
  requests: number;
  credits: number;
  seconds: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  measured: ("requests" | "credits" | "seconds" | "inputTokens" | "outputTokens" | "totalTokens")[];
  reportedUsd: number;
  estimatedUsd: number;
  pricedSamples: number;
  missing: {
    [k: string]: number;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RemoteTaskStatus".
 */
export interface RemoteTaskStatus {
  callId: CallId;
  server: string;
  tool: string;
  state: "dispatching" | "working" | "input_required";
  startedAt: string;
  /**
   * When the state last changed.
   */
  changedAt: string;
  /**
   * When the server last answered a status check. Absent before the first answer.
   */
  lastAnsweredAt?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RemoteTaskList".
 */
export interface RemoteTaskList {
  tasks: RemoteTaskStatus[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "RemoteTaskEnd".
 */
export interface RemoteTaskEnd {
  /**
   * cancelled only when the server reported it. unavailable when no task was open.
   */
  status: "cancelled" | "completed" | "failed" | "expired" | "unknown" | "unavailable";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationUsage".
 */
export interface ConversationUsage {
  time: {
    durationMs: number;
    complete: boolean;
    active: boolean;
  };
  costs: {
    coverageSince: string | null;
    currency: "USD";
    complete: boolean;
    /**
     * Known direct costs, or null when no direct amount was measured or estimated.
     */
    knownUsd: number | null;
    totals: ConversationUsageGroup[];
  };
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
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for every message about that subject. It is shown above the message. Omit without one.
   */
  topic?: Topic;
  /**
   * One sentence that says what this is about and what was decided last, on one line, such as 'We are picking the tiles; the grey floor tiles are already ordered.' It is shown before the message, so do not repeat it there. Omit without one.
   */
  context?: string;
  /**
   * The notice in plain words. It may be read aloud.
   */
  text: string;
  /**
   * silent is kept without speaking. pause waits for a pause in the call. now is for urgent task notices; without a task it also waits for a pause.
   */
  priority: MessagePriority;
  /**
   * Your name, shown with the notice. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * A later notice with the same key replaces your earlier current one, such as build-status. Omit to keep both.
   */
  key?: string;
  /**
   * Unique value of this notice. Repeat it only to retry the same notice. Omit without retries.
   */
  idempotency_key?: string;
  /**
   * Notice validity in seconds from first acceptance. Omit for no time limit.
   */
  expires_in?: number;
  /**
   * true rejects the notice unless a voice client is attached to the destination conversation. Omit or false to keep it either way.
   */
  only_if_active?: boolean;
  /**
   * upl_ IDs of files in the destination conversation to show with the notice, stored there with file_upload first. text describes them. Omit without files.
   *
   * @minItems 1
   * @maxItems 10
   */
  files?:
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
      ];
  /**
   * ID of your open task that this belongs to. Omit to send as an authenticated sender without one.
   */
  task_id?: TaskId;
  /**
   * Destination conversation, as named in the request. Omit to use the one of your task or the default for you.
   */
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpAskInput".
 */
export interface McpAskInput {
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for every message about that subject. It is shown above the message. Omit without one.
   */
  topic?: Topic;
  /**
   * One sentence that says what this is about and what was decided last, on one line, such as 'We are picking the tiles; the grey floor tiles are already ordered.' It is shown before the message, so do not repeat it there. Omit without one.
   */
  context?: string;
  /**
   * The question in plain words. It may be read aloud.
   */
  question: string;
  /**
   * Your name, shown with the question. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Unique value of this question. Repeat it only to retry the same question.
   */
  idempotency_key: string;
  /**
   * Choices to offer. Omit for a free answer.
   *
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
  /**
   * How long this call waits for the answer before it returns. Omit or set 0 to return at once.
   */
  wait_seconds?: number;
  /**
   * Seconds until the question expires. Omit for no time limit.
   */
  expires_in?: number;
  /**
   * true rejects the question unless a voice client is attached to the destination conversation. Omit or false to keep it either way.
   */
  only_if_active?: boolean;
  /**
   * ID of your open task that this belongs to. Omit to send as an authenticated sender without one.
   */
  task_id?: TaskId;
  /**
   * Destination conversation, as named in the request. Omit to use the one of your task or the default for you.
   */
  conversation_id?: ConversationId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilitySearchChoice".
 */
export interface CapabilitySearchChoice {
  id: string;
  label: string;
  needs: "key" | "url";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilityChange".
 */
export interface CapabilityChange {
  tools?: {
    read?: boolean;
    glob?: boolean;
    grep?: boolean;
    skills_list?: boolean;
    skill_load?: boolean;
    mcp_discover?: true;
    mcp_call?: true;
    status?: true;
    web_fetch?: boolean;
    write?: boolean;
    edit?: boolean;
    bash?: boolean;
  };
  agents?: {
    claude?: boolean;
    codex?: boolean;
    pi?: boolean;
    opencode?: boolean;
    goose?: boolean;
    desk?: boolean;
  };
  handWork?: {
    claude?: boolean;
    codex?: boolean;
    pi?: boolean;
    opencode?: boolean;
    goose?: boolean;
    desk?: boolean;
  };
  search?: CapabilitySearchSelection;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilityAgent".
 */
export interface CapabilityAgent {
  name: CodingAgentKind;
  detected: boolean;
  runner: boolean;
  configured?: "unlock" | "profile";
  handWork: boolean;
  /**
   * Only for a running session: the name of the token that takes its tasks.
   */
  sender?: string;
  /**
   * Why this agent cannot be removed now and how to get there, such as a task that still waits.
   */
  removalBlocked?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilitySearch".
 */
export interface CapabilitySearch {
  mode: "off" | "hosted" | "builtin" | "custom";
  provider?: string;
  base_url?: string;
  api_key?: string;
  hostedUnavailable?: string;
  choices: CapabilitySearchChoice[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CodingAgentToken".
 */
export interface CodingAgentToken {
  id: string;
  sender: string;
  submit: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "OAuthClientAccess".
 */
export interface OAuthClientAccess {
  id: string;
  name?: string;
  submit: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ClientAccessSettings".
 */
export interface ClientAccessSettings {
  authMode: "none" | "token" | "oidc";
  editable: boolean;
  issued: CodingAgentToken[];
  configuredId?: string;
  oauth?: OAuthClientAccess[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentCheckInput".
 */
export interface AgentCheckInput {
  agent: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSelection".
 */
export interface AgentSelection {
  agent: string | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentCheck".
 */
export interface AgentCheck {
  status: "passed" | "failed" | "blocked" | "unsupported";
  detail: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentSettingsTarget".
 */
export interface AgentSettingsTarget {
  name: string;
  source: string;
  workingFolder?: string;
  folderSource?: string;
  executionRoute: AgentExecutionRoute;
  voice: "allowed" | "disabled";
  handWork: boolean;
  check: boolean;
  actions: ("follow-up" | "questions" | "permissions" | "cancel" | "working-folder")[];
  recovery?: "reattach" | "lost";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CapabilitySettings".
 */
export interface CapabilitySettings {
  file: string;
  pending: boolean;
  busy?: string;
  tools: {
    name: CapabilityTool;
    enabled: boolean;
  }[];
  skillTools?: {
    name: CapabilitySkillTool;
    enabled: boolean;
  }[];
  allTools: boolean;
  agents: CapabilityAgent[];
  preferredAgent?: string | null;
  agentTargets?: AgentSettingsTarget[];
  otherAgents: string[];
  search: CapabilitySearch;
  locked: ("tools" | "agents" | "search" | "handWork")[];
  mcpUrl: string;
  tokens: CodingAgentToken[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CodingAgentTokenResult".
 */
export interface CodingAgentTokenResult {
  settings: CapabilitySettings;
  token?: string;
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
  /**
   * get reads the current mode. ask or auto changes it.
   */
  mode: "get" | "ask" | "auto";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ExternalAgentSubmitInput".
 */
export interface ExternalAgentSubmitInput {
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for everything about that subject. It is shown above the task and its result. Omit without one.
   */
  topic?: Topic;
  /**
   * Name of an agent you are allowed to use.
   */
  agent: string;
  /**
   * The work itself, complete and with the context the agent needs to do it.
   */
  prompt: string;
  /**
   * A new unique value for each new task, such as summarize-notes-1. The same value returns the same task.
   */
  idempotency_key: string;
  /**
   * Conversation that gets the task. Omit for the default one.
   */
  conversation_id?: ConversationId;
  /**
   * Model for this task, in the user's words. Omit to use the agent's own configuration.
   */
  model?: string | null;
  /**
   * Reasoning effort for this task, such as low, medium or high. Omit to use the agent's own configuration.
   */
  effort?: string | null;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent. Omit for a new task.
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
  executionRoute?: AgentExecutionRoute;
  title: string;
  output: string;
  total: number;
  nextOffset: number | null;
  outputTruncated: boolean;
  createdAt: string;
  lastUpdatedAt: string;
  contentKind: "external";
  ran?: AgentRunSettings1;
  rejectionDetail?: AgentRejectionDetail1;
  rejectionCode?: AgentRejectionCode;
  /**
   * Why the task did not start and what to do, such as which key is missing.
   */
  rejectionMessage?: string;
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
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for everything about that subject. It is shown above the task and its result. Omit without one.
   */
  topic?: Topic;
  agent: string;
  prompt: string;
  idempotency_key?: string;
  conversation_id?: ConversationId;
  /**
   * Model for this task, in the user's words. Omit to use the agent's own configuration.
   */
  model?: string | null;
  /**
   * Reasoning effort for this task, such as low, medium or high. Omit to use the agent's own configuration.
   */
  effort?: string | null;
  /**
   * Continue the ACP session of this settled task, owned by the same caller in the same conversation and agent.
   */
  resume_task_id?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactAuthor".
 */
export interface ArtifactAuthor1 {
  kind: "model" | "user" | "client";
  name?: string;
}
/**
 * The PDF, HTML, audio or video file that an artifact shows. The artifact's text is then only its summary.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactFile".
 */
export interface ArtifactFile1 {
  id: AttachmentId;
  name: string;
  mediaType: string;
  size: number;
}
/**
 * One text of a conversation without its wording.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactSummary".
 */
export interface ArtifactSummary {
  /**
   * The topic of the text, or of the task that returned the file.
   */
  topic?: Topic;
  id: ArtifactId;
  title: string;
  revision: number;
  changedBy: ArtifactAuthor1;
  updatedAt: string;
  state: "open" | "closed";
  /**
   * A version of another sender that nobody has read.
   */
  unread: boolean;
  file?: ArtifactFile1;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ConversationArtifacts".
 */
export interface ConversationArtifacts {
  /**
   * The last written text first.
   */
  artifacts: ArtifactSummary[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactEdit".
 */
export interface ArtifactEdit {
  /**
   * Exact passage of the current text. It must occur exactly once.
   */
  old: string;
  /**
   * What takes its place.
   */
  new: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactCreate".
 */
export interface ArtifactCreate {
  /**
   * A short, stable name of the subject, on one line, such as 'Kitchen renovation'. Use the same words for everything about that subject. It is shown above the text or file. Omit without one.
   */
  topic?: Topic;
  /**
   * Conversation to show it in, as named in the request.
   */
  conversation_id: ConversationId;
  /**
   * Short heading of the text.
   */
  title: string;
  /**
   * Markdown text to show. With file_id it is the summary of the file and may be left out.
   */
  text?: string;
  /**
   * upl_ ID of a PDF, HTML, audio or video file of this conversation to show instead of a text. A file has one artifact; naming it again returns that one. Omit for a text.
   */
  file_id?: AttachmentId;
  /**
   * Your name, shown with the text. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Unique value of this text. Repeat it only to retry. Omit without retries.
   */
  idempotency_key?: string;
}
/**
 * A change to the revision that the sender has read. Give exactly one of edits and text.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactChange".
 */
export interface ArtifactChange {
  revision: number;
  /**
   * Passages to replace, all or none. No two may overlap.
   *
   * @minItems 1
   */
  edits?: [ArtifactEdit, ...ArtifactEdit[]];
  /**
   * The whole new text.
   */
  text?: string;
  /**
   * Your name, shown with the text. Without it, the name of your credential.
   */
  sender?: string;
  idempotency_key?: string;
}
/**
 * Why a change was not made, with the artifact as it is now.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactRefusal".
 */
export interface ArtifactRefusal {
  error: string;
  code: "stale_revision" | "empty_old" | "text_not_found" | "ambiguous_text" | "overlapping_edits" | "view_only";
  /**
   * Which edit, counted from 1.
   */
  edit?: number;
  /**
   * How often its old occurs.
   */
  count?: number;
  artifact: Artifact;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpArtifactLookup".
 */
export interface McpArtifactLookup {
  /**
   * art_ ID of the text or file to delete.
   */
  artifact_id: ArtifactId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpArtifactOpen".
 */
export interface McpArtifactOpen {
  /**
   * art_ ID of the text to show.
   */
  artifact_id: ArtifactId;
  /**
   * Words of a heading, or a passage of the text that occurs exactly once. Omit to open without a jump, and with step.
   */
  at?: string;
  /**
   * Step of the diagram, counted from 1. Omit for a passage or for no jump.
   */
  step?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpArtifactRead".
 */
export interface McpArtifactRead {
  /**
   * art_ ID from the request.
   */
  artifact_id: ArtifactId;
  /**
   * For a file: where to continue its document text, the next_offset of the last page. Omit for the first page.
   */
  offset?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpArtifactChange".
 */
export interface McpArtifactChange {
  /**
   * art_ ID of the text to change.
   */
  artifact_id: ArtifactId;
  /**
   * The revision you read.
   */
  revision: number;
  /**
   * Passages to replace, all or none. Give exactly one of edits and text.
   *
   * @minItems 1
   */
  edits?: [ArtifactEdit, ...ArtifactEdit[]];
  /**
   * The whole new text. Omit when you give edits.
   */
  text?: string;
  /**
   * Your name, shown with the text. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Unique value of this change. Repeat it only to retry. Omit without retries.
   */
  idempotency_key?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactOpen".
 */
export interface ArtifactOpen {
  /**
   * Words of a heading, or a passage of the text that occurs exactly once. Omit to open without a jump, and with step.
   */
  at?: string;
  /**
   * Step of the diagram, counted from 1. Omit for a passage or for no jump.
   */
  step?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactOpened".
 */
export interface ArtifactOpened {
  artifact_id: ArtifactId;
  revision: number;
  state: "open";
  /**
   * The step on screen.
   */
  step?: number;
  /**
   * Why the text opened without the jump that was asked for.
   */
  place?: "text_not_found" | "ambiguous_text" | "no_step" | "view_only";
  /**
   * For ambiguous_text how often the passage occurs, for no_step how many steps there are.
   */
  count?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactDeleted".
 */
export interface ArtifactDeleted {
  deletedId: ArtifactId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactAction".
 */
export interface ArtifactAction {
  action: "open" | "close" | "undo" | "seen";
  /**
   * Required for undo, the revision whose last change to take back, and for seen, the revision that was in sight.
   */
  revision?: number;
  /**
   * For open: the step of the diagram to show. Omit to leave it.
   */
  step?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ArtifactInput".
 */
export interface ArtifactInput {
  /**
   * What to do with a text.
   */
  action: "open" | "close" | "edit" | "undo" | "delete";
  /**
   * art_ ID of an existing artifact. Omit when open creates a new one.
   */
  id?: string;
  /**
   * Short heading of a new artifact. Omit unless open creates one.
   */
  title?: string;
  /**
   * Markdown text of a new artifact, or for edit the whole new text. Omit unless open creates a text without result_id or edit replaces the whole text.
   */
  text?: string;
  /**
   * For edit: passages to replace. Each old must occur exactly once and no two may overlap. Omit unless edit replaces passages instead of the whole text.
   */
  edits?: {
    /**
     * Exact passage of the current text.
     */
    old: string;
    /**
     * What takes its place.
     */
    new: string;
  }[];
  /**
   * Revision that edit or undo changes. Omit for other actions.
   */
  revision?: number;
  /**
   * For open with a title: call_ or task_ ID whose finished result becomes the text. Omit unless open copies a result.
   */
  result_id?: string;
  /**
   * For open with an id: where to continue a long text, the nextOffset of the last page. Omit to start at the beginning.
   */
  offset?: number;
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
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "FileUpload".
 */
export interface FileUpload {
  /**
   * Conversation that gets the file, as named in the request.
   */
  conversation_id: ConversationId;
  /**
   * File name to show.
   */
  name: string;
  /**
   * MIME type, such as image/png.
   */
  media_type: string;
  /**
   * Exact number of bytes.
   */
  size: number;
  /**
   * SHA-256 of the bytes in lowercase hexadecimal.
   */
  sha256: string;
  /**
   * Your name, stored with the file. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Unique value of this upload. Repeat it only to retry the same upload. Omit without retries.
   */
  idempotency_key?: string;
}
/**
 * Where to send the bytes. upload_url and expires_at are absent once the file is stored.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "FileUploadTicket".
 */
export interface FileUploadTicket {
  file_id: AttachmentId;
  upload_url?: string;
  expires_at?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "FileLookup".
 */
export interface FileLookup {
  /**
   * Conversation that holds the file.
   */
  conversation_id: ConversationId;
  /**
   * upl_ ID of the file.
   */
  file_id: AttachmentId;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "FileDownloadTicket".
 */
export interface FileDownloadTicket {
  file_id: AttachmentId;
  conversation_id: ConversationId;
  name: string;
  media_type: string;
  size: number;
  /**
   * Who uploaded the file, when a session did.
   */
  sender?: string;
  download_url: string;
  expires_at: string;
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
 * Browser choices for titles and summaries. Null restores the profile.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelRoleOverrides".
 */
export interface ModelRoleOverrides {
  /**
   * Enable or disable conversation summaries. Null restores the profile choice.
   */
  summaries?: boolean | null;
  /**
   * Enable or disable model titles. Null restores the profile choice.
   */
  titles?: boolean | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ModelRoleSettings".
 */
export interface ModelRoleSettings {
  summaryEnablement?: {
    enabled: boolean;
    inherited: boolean;
    overridden: boolean;
    available: boolean;
    /**
     * List label of the voice provider's summary model.
     */
    model?: string;
    problem?: string;
  };
  summaries: "model" | "local" | "off";
  typed: {
    source: "live-adapter" | "none";
    model?: string;
    sharedReasoning?: true;
    /**
     * Text models of the voice provider for typed replies, when no adapter setting lists them.
     */
    choices?: {
      model: string;
      label: string;
      efforts: string[];
      defaultEffort?: string;
    }[];
  };
  callControl: {
    source: "live-reasoning" | "voice";
    model?: string;
  };
  titles: {
    enabled: boolean;
    inherited: boolean;
    origin: string;
    overridden: boolean;
    /**
     * The voice provider has a title model.
     */
    available: boolean;
    /**
     * List label of the voice provider's title model.
     */
    model?: string;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettingsInput".
 */
export interface LiveSettingsInput {
  /**
   * Set or clear only the language preference for this installation or its trusted working folder. Omit for the existing folder and profile settings.
   */
  scope?: "global" | "project";
  /**
   * Set the language for the next call. Null clears the override in the requested scope.
   */
  language?: string | null;
  adapter?: AdapterName;
  modelRoles?: ModelRoleOverrides;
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
 * via the `definition` "SetupError".
 */
export interface SetupError {
  error: string;
  code:
    | "setup_required"
    | "invalid_content_type"
    | "body_too_large"
    | "invalid_input"
    | "setup_failed"
    | "environment_key_missing"
    | "invalid_key"
    | "model_list_forbidden"
    | "provider_unavailable"
    | "live_model_unavailable"
    | "key_already_saved"
    | "profile_exists"
    | "profile_conflict"
    | "key_save_failed"
    | "profile_save_failed"
    | "key_saved_profile_failed"
    | "profile_saved_restart_required"
    | "setup_in_progress"
    | "unsupported_provider";
  reason?: SetupIssue;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SetupStatus".
 */
export interface SetupStatus {
  status: "setup_required" | "ready";
  preloadVoiceDetector?: boolean;
  providers?: {
    id: AdapterName;
    label: string;
    costNote: string;
    keyUrl: string;
    environmentVariable?: string;
  }[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SetupResult".
 */
export interface SetupResult {
  status: "ready";
  store: "bun" | "file" | "env";
  warning?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSelectionStatus".
 */
export interface LiveSelectionStatus {
  changeId: string;
  status: "applied" | "pending" | "rejected" | "next-call";
  model: string;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  message?: string;
  previousModel?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveSettings".
 */
export interface LiveSettings {
  selected: AdapterName;
  selectedOrigin: string;
  language?: {
    value?: string;
    default?: string;
    origin?: string;
    /**
     * Saved language by scope. Null means inherited. The project property is available only for a trusted working folder.
     */
    preferences?: {
      global: string | null;
      project?: string | null;
      folderProfile?: string;
    };
    overridden: boolean;
    options: string[];
  };
  adapters: LiveAdapterSettings[];
  call?: LiveSelectionStatus1;
  /**
   * Where a reasoning change can apply on the current voice connection. Independent of whether its reasoning model is known.
   */
  callReasoningApplies?: "next-response" | "next-call";
  /**
   * Reasoning model for the active call, independent of typed input and agent execution.
   */
  callReasoning?: {
    model: string;
    selectable?: true;
    usesVoiceModel?: true;
  };
  /**
   * Configured agent execution routes, separate from the call model.
   */
  agents?: AgentExecutionChoice[];
  modelRoles?: ModelRoleSettings;
  callSummaryModel?: string;
  typedInput?: {
    direct: boolean;
    model?: string;
    selectable?: true;
    problem?: string;
  };
  applies: "next-call";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveAdapterSettings".
 */
export interface LiveAdapterSettings {
  catalog?: ModelCatalogStatus;
  descriptor: LiveSettingsDescriptor;
  values: AdapterSettingsValues;
  defaults: AdapterSettingsValues;
  overrides: AdapterSettingsValues;
  defaultOrigins?: {
    [k: string]: string;
  };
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
 * Status of the reasoning model or effort change.
 */
export interface LiveSelectionStatus1 {
  changeId: string;
  status: "applied" | "pending" | "rejected" | "next-call";
  model: string;
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  message?: string;
  previousModel?: string;
}
/**
 * Installation-wide warning thresholds in USD. Omit a threshold to turn it off. Calendar periods use the named time zone.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CostWarningPreferences".
 */
export interface CostWarningPreferences {
  timeZone: string;
  dailyUsd?: number;
  monthlyUsd?: number;
}
/**
 * Current local calendar period. A null amount means there are no recorded amounts of that kind. Estimates and missing evidence can change.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CostWarningPeriod".
 */
export interface CostWarningPeriod {
  period: "day" | "month";
  from: string;
  until: string;
  thresholdUsd: number | null;
  reached: boolean;
  reportedUsd: number | null;
  estimatedUsd: number | null;
  missing: {
    [k: string]: number;
  };
  externalSamples: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CostWarnings".
 */
export interface CostWarnings {
  preferences: CostWarningPreferences;
  /**
   * False if the saved preferences could not be read. The response uses the defaults in that case.
   */
  preferencesAvailable: boolean;
  coverageSince: string;
  periods: CostWarningPeriod[];
}
/**
 * Whether the canvas preview is on. While it is off, the server offers no canvas route, tool or context.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasPreview".
 */
export interface CanvasPreview {
  enabled: boolean;
}
/**
 * Whether this server checks for a newer release, once a day and when the Updates page is open.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "UpdateCheckPreference".
 */
export interface UpdateCheckPreference {
  enabled: boolean;
}
/**
 * The running build and the state of its background release check.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "UpdateSettings".
 */
export interface UpdateSettings {
  enabled: boolean;
  runningVersion: string;
  status: "disabled" | "checking" | "unavailable" | "current" | "available";
  availableVersion?: string;
  instructions?: string;
}
/**
 * A newer release this server already knows about. Empty without one and while update checks are off. Reading it contacts nothing.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "UpdateNotice".
 */
export interface UpdateNotice {
  availableVersion?: string;
  releaseNotesUrl?: string;
  /**
   * Updates the server when run on its computer. Absent when the installation method is unknown.
   */
  command?: string;
}
/**
 * Working-folder and profile overrides. Omit a limit to inherit it. Zero disables it.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallLimitsInput".
 */
export interface CallLimitsInput {
  /**
   * End a call after this many seconds without speech, typed input or model output. Defaults to 600. Zero disables it.
   */
  safetyCloseAfterSeconds?: number;
  /**
   * Maximum wall-clock duration of a call, including reconnections. Defaults to 7200. Zero disables it.
   */
  maxCallSeconds?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallLimitValue".
 */
export interface CallLimitValue {
  seconds: number;
  origin: string;
  inheritedSeconds: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CallLimits".
 */
export interface CallLimits {
  safetyCloseAfterSeconds: CallLimitValue;
  maxCallSeconds: CallLimitValue;
  scope: "folder-profile";
  applies: "next-call";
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
 * via the `definition` "EffectiveSetting".
 */
export interface EffectiveSetting {
  label: string;
  value: AdapterSettingValue;
  source:
    | "defaults"
    | "profile"
    | "project-profile"
    | "unlock"
    | "browser-settings"
    | "environment"
    | "global"
    | "project"
    | "command-line"
    | "listener";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpConnectionInput".
 */
export interface McpConnectionInput {
  server: string;
  url: string;
  oauth?: boolean;
  bearerEnvironment?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpEnabledInput".
 */
export interface McpEnabledInput {
  server: string;
  enabled: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpConnectionPreferences".
 */
export interface McpConnectionPreferences {
  connections: McpConnectionInput[];
  disabled: string[];
  /**
   * Explicit server selection in this working folder. A revision selects only the reviewed connection.
   */
  selection?: {
    [k: string]: false | McpConnectionRevision;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpConnectionChange".
 */
export interface McpConnectionChange {
  saved: true;
  restartRequired: boolean;
  tools?: McpToolReload;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpReloadedTool".
 */
export interface McpReloadedTool {
  name: string;
  qualifiedName: string;
  direct: "current-call" | "sent" | "next-call" | "unavailable";
  /**
   * When the profile offers mcp_call for this route.
   */
  generic: "current-call" | "next-call" | "unavailable";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpConnectionCheck".
 */
export interface McpConnectionCheck {
  status: "ok" | "needs auth" | "error";
  target: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpConnectionCheckInput".
 */
export interface McpConnectionCheckInput {
  server: string;
  revision: McpConnectionRevision;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpSelectionInput".
 */
export interface McpSelectionInput {
  server: string;
  revision: McpConnectionRevision;
  selected: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpServerStatus".
 */
export interface McpServerStatus {
  name: string;
  /**
   * Configuration path for display only.
   */
  sourcePath: string;
  transport: "stdio" | "http" | "unsupported";
  status: "ok" | "needs auth" | "error";
  checked?: boolean;
  source?: "settings" | "global" | "project" | "codex";
  activeTarget?: string;
  savedTarget?: string;
  /**
   * Identifies the saved connection displayed for an explicit check.
   */
  savedRevision?: string;
  restartRequired?: boolean;
  /**
   * Revision of the loaded connection available for explicit selection.
   */
  selectionRevision?: McpConnectionRevision;
  selectedAfterRestart?: boolean;
  enabled?: boolean;
  editable?: McpConnectionInput;
  /**
   * Tools discovered for this conversation and their present call availability.
   */
  tools?: McpReloadedTool[];
  selected: boolean;
  oauth: boolean;
  /**
   * An OAuth grant is stored for this server.
   */
  signedIn: boolean;
  /**
   * Known access token expiry in Unix milliseconds.
   */
  expiresAt?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpSettings".
 */
export interface McpSettings {
  servers: McpServerStatus[];
  configFiles: string[];
  configError: boolean;
  canManage?: boolean;
  permissions?: McpToolPermissions;
  profileFile: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpToolPermissions".
 */
export interface McpToolPermissions {
  discover: "allowed" | "missing" | "pending";
  call: "allowed" | "missing" | "pending" | "unavailable";
  status: "allowed" | "missing" | "pending" | "unavailable";
  scope: "working-folder" | "profile";
  locked: boolean;
  busy?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpSignIn".
 */
export interface McpSignIn {
  authorizationUrl: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "McpSignOut".
 */
export interface McpSignOut {
  signedOut: true;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InstructionSnapshot".
 */
export interface InstructionSnapshot {
  loadedAt: string;
  levels: {
    folder: string;
    kind: "global-rule" | "project-rule";
    file: {
      path: string;
      loaded: boolean;
    } | null;
    shadowed: string[];
  }[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "InstructionSettings".
 */
export interface InstructionSettings {
  active: InstructionSnapshot | null;
  next: InstructionSnapshot;
  projectTrusted: boolean;
  skills: RuleFiles;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillSettingsInput".
 */
export interface SkillSettingsInput {
  scope: "global" | "project" | "folder";
  /**
   * Replace the native source selection, or use null to inherit it.
   */
  skill_sources?: NativeSkillSource[] | null;
  /**
   * Replace the explicit directories with absolute or home-relative paths, or use null to inherit them.
   */
  skill_paths?: string[] | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillSourceSelection".
 */
export interface SkillSourceSelection {
  skill_sources: {
    value: NativeSkillSource[];
    origin: string;
  };
  skill_paths: {
    value: string[];
    origin: string;
  };
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillSnapshot".
 */
export interface SkillSnapshot {
  loadedAt: string;
  roots: {
    path: string;
    kind: "standard" | "native" | "explicit";
    scope: "global" | "project" | "profile";
    native?: NativeSkillSource;
    status: "disabled" | "missing" | "ready" | "error";
    diagnostics: string[];
  }[];
  entries: {
    name: string;
    description: string;
    installedPath: string;
    resolvedPath: string;
    linked: boolean;
    root: number;
    status: "selected" | "shadowed" | "filtered";
  }[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SkillSettings".
 */
export interface SkillSettings {
  active: SkillSnapshot | null;
  next: SkillSnapshot;
  projectTrusted: boolean;
  selection: SkillSourceSelection;
  global: SkillSourceSelection;
  folder: SkillSourceSelection | null;
  project: SkillSourceSelection | null;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "BrowserEffectiveConfig".
 */
export interface BrowserEffectiveConfig {
  /**
   * Name of the profile in use.
   */
  profile?: string;
  /**
   * Read-only capability settings from the running profile.
   */
  capabilities?: {
    /**
     * Display path for the active settings file, relative to the OVH home or working folder.
     */
    profileFile?: string;
    tools: EffectiveSetting[];
    agents: EffectiveSetting[];
    handWork: EffectiveSetting[];
  };
  voice: {
    provider: EffectiveSetting;
    model?: EffectiveSetting;
  };
  sections: {
    title: string;
    settings: EffectiveSetting[];
  }[];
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
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "LiveVoiceList".
 */
export interface LiveVoiceList {
  adapter: AdapterName;
  /**
   * The language code that the provider list was read for.
   */
  language: string;
  /**
   * The languages that can be asked for.
   */
  languages: string[];
  /**
   * The voices of the language, then the built-in voices that it does not name.
   */
  voices: LiveSettingOption[];
  /**
   * The voice of a call in the requested language for which nobody chose one. Omitted when the provider decides.
   */
  defaultVoice?: string;
  catalog: ModelCatalogStatus;
}
/**
 * The keys that the settings added per agent, as references to the key store.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentKeyBindings".
 */
export interface AgentKeyBindings {
  agents: {
    [k: string]: AgentSecretReferences;
  };
}
/**
 * The model and thinking level saved for one agent. A missing value means the agent's default.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentModelPreference".
 */
export interface AgentModelPreference {
  model?: string;
  modelName?: string;
  effort?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentModelPreferences".
 */
export interface AgentModelPreferences {
  agents: {
    [k: string]: AgentModelPreference;
  };
}
/**
 * Replaces what is saved for one agent. Leave a value out to use the agent's default.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentModelChange".
 */
export interface AgentModelChange {
  agent: string;
  preference: AgentModelPreference;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentModelEntry".
 */
export interface AgentModelEntry {
  name: string;
  /**
   * choice: model and thinking can be saved. fixed: the configuration sets the model. none: the agent offers no choice.
   */
  kind: "choice" | "fixed" | "none";
  preference: AgentModelPreference;
  fixedModel?: string;
  /**
   * A trait of the agent that the user should know before choosing.
   */
  quirk?: "never-asks" | "own-mode" | "changes-own-default";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentModelList".
 */
export interface AgentModelList {
  agents: AgentModelEntry[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentOfferedValue".
 */
export interface AgentOfferedValue {
  value: string;
  name: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentOptionsInput".
 */
export interface AgentOptionsInput {
  agent: string;
  /**
   * Read the thinking levels of this model. Without it, those of the agent's default.
   */
  model?: string;
}
/**
 * What the agent offered just now, read from a session without a prompt.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "AgentOptions".
 */
export interface AgentOptions {
  status: "listed" | "failed";
  /**
   * Why the read failed and what to do, when OVH knows it.
   */
  detail?: string;
  models: AgentOfferedValue[];
  efforts: AgentOfferedValue[];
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
/**
 * A change of the working folder itself. It belongs to no conversation and shares the event cursor of Event.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "FolderEvent".
 */
export interface FolderEvent {
  schemaVersion: 1;
  seq: number;
  time: string;
  type: "decision.changed" | "canvas.changed" | "canvas.present" | "senders.changed";
  folder: string;
  source: string;
  refs: string[];
  data: JsonValue;
}
/**
 * One command for the canvas. Hand, MCP, REST and voice send the same shape.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasCommand".
 */
export interface CanvasCommand {
  /**
   * What to do. No action answers, approves, sends or deletes anything.
   */
  action:
    | "list"
    | "open"
    | "close"
    | "move"
    | "resize"
    | "tile"
    | "swap"
    | "raise"
    | "lower"
    | "fold"
    | "unfold"
    | "pin"
    | "unpin"
    | "group"
    | "ungroup"
    | "shelve"
    | "zoom"
    | "enlarge"
    | "restore"
    | "focus"
    | "overview"
    | "tidy"
    | "undo"
    | "redo";
  /**
   * The one item the action is about. Omit for list, overview, tidy, undo, redo, for actions that take items, and with focus to clear the focus.
   */
  item?: CanvasItemRef;
  /**
   * The items for close, shelve, fold, unfold, pin, unpin, group and ungroup, and the two items for swap. Omit for other actions.
   *
   * @minItems 1
   */
  items?: [CanvasItemRef, ...CanvasItemRef[]];
  /**
   * A named group of items to act on, instead of item or items. Omit otherwise.
   */
  set?: string;
  /**
   * With group: name of the set that the items form. With ungroup: the set to dissolve. Omit otherwise.
   */
  name?: string;
  /**
   * With open: dec_, doc_ or art_ ID, series key or fixed name of what to put on the canvas. Omit when item names it.
   */
  ref?: string;
  /**
   * With open and move: place the item next to this one. Omit without a neighbor.
   */
  beside?: CanvasItemRef;
  /**
   * With move: column of the left edge, from 0 to 95. Omit with edge or beside.
   */
  x?: number;
  /**
   * With move: row of the top edge, from 0 to 53. Omit with edge or beside.
   */
  y?: number;
  /**
   * With move: the edge to move to. Omit otherwise.
   */
  edge?: "left" | "right" | "top" | "bottom";
  /**
   * With tile: the part of the canvas to fill. Omit with restore.
   */
  zone?:
    | "left"
    | "right"
    | "top"
    | "bottom"
    | "top_left"
    | "top_right"
    | "bottom_left"
    | "bottom_right"
    | "left_third"
    | "center_third"
    | "right_third"
    | "left_two_thirds"
    | "center_two_thirds"
    | "right_two_thirds"
    | "all"
    | "center";
  /**
   * With resize: width in columns, at least 12. Omit with scale or fit.
   */
  w?: number;
  /**
   * With resize: height in rows, at least 8. Omit with scale or fit.
   */
  h?: number;
  /**
   * With resize: factor for width and height, such as 1.25. Omit with w, h and fit.
   */
  scale?: number;
  /**
   * With resize: measured height of the content in rows; the window takes it at its width. Omit with w, h and scale.
   */
  fit?: number;
  /**
   * With shelve: put everything into the shelf except the named items or set. Omit to shelve the named ones.
   */
  others?: true;
  /**
   * With tile: return to the size before tiling. Omit with zone.
   */
  restore?: true;
  /**
   * With raise: lay the item in front of this one and keep its head free. Omit to raise above all.
   */
  over?: CanvasItemRef;
  /**
   * With lower: lay the item behind this one. Omit to lower below all.
   */
  under?: CanvasItemRef;
  /**
   * With zoom: size of the content in percent. Omit with step.
   */
  percent?: number;
  /**
   * With zoom: make the content this many percent larger than it is now, or smaller with a negative number. Omit with percent and step.
   */
  by_percent?: number;
  /**
   * With zoom: one step smaller (-1) or larger (1). Omit with percent.
   */
  step?: -1 | 1;
  /**
   * With enlarge, restore, focus and overview: desk, phone, call or the ID of one browser. Omit for the desk.
   */
  screen?: string;
  /**
   * With overview: true shows all windows side by side, false goes back. Omit for other actions.
   */
  show?: boolean;
  /**
   * With tidy: keep the window sizes or use the default arrangement. Omit to keep them.
   */
  sizes?: "keep" | "default";
  /**
   * With undo: take back only what this author did. Omit for the last change of anyone.
   */
  by?: string;
  /**
   * With list: only changes by others after this seq. With undo: take back everything by others since this seq. Omit otherwise.
   */
  since?: number;
  /**
   * With list: next of the last result, to read the rest. Omit for the first part.
   */
  after?: string;
  /**
   * The screen kind that places and sizes are meant for. Omit for desk.
   */
  class?: CanvasClass;
  /**
   * Your name, shown with what you send. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Name of the machine you run on. Omit if it does not matter.
   */
  host?: string;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * Where an item stands on one kind of screen. Without x, y, w and h it has no place yet.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasView".
 */
export interface CanvasView {
  class: CanvasClass;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  z: number;
  /**
   * Minimized into the shelf.
   */
  shelved: boolean;
  /**
   * Only the head is shown.
   */
  folded: boolean;
  /**
   * Size of the content in percent.
   */
  zoom: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasItem".
 */
export interface CanvasItem {
  id: CanvasItemId;
  /**
   * The short number to name the item by. Absent for a fixed window.
   */
  number?: number;
  /**
   * Name of a fixed window. Absent for other items.
   */
  name?: string;
  /**
   * dec_, doc_ or art_ ID, series key or fixed name of what the item shows.
   */
  ref: string;
  kind: "decision" | "series" | "document" | "artifact" | "window";
  title: string;
  /**
   * False while the item waits in the inbox.
   */
  on_canvas: boolean;
  /**
   * Keeps its place when the canvas is tidied.
   */
  pinned: boolean;
  /**
   * Name of the set that the item belongs to. Absent without one.
   */
  set?: string;
  /**
   * Who brought what the item shows. Absent if unknown.
   */
  sender?: string;
  /**
   * Place of the window in words, such as top left. Absent unless it shows as a window.
   */
  where?: string;
  /**
   * Size of the window in words. Absent unless it shows as a window.
   */
  size?: "small" | "medium" | "large";
  /**
   * Number of the window in front that covers part of this one. Absent if none does.
   */
  covered_by?: number;
  /**
   * The item that the user last clicked, opened or changed. Absent for others.
   */
  selected?: true;
  views: CanvasView[];
}
/**
 * A property that undo or redo left as it is.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasConflict".
 */
export interface CanvasConflict {
  item: CanvasItemId;
  number?: number;
  property: "on_canvas" | "place" | "size" | "layer" | "shelved" | "folded" | "pinned" | "zoom" | "set";
  /**
   * Who changed the property later.
   */
  by: string;
}
/**
 * One entry of the command log.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasChange".
 */
export interface CanvasChange {
  seq: number;
  time: string;
  author: string;
  action: string;
  items: CanvasItemId[];
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasCounts".
 */
export interface CanvasCounts {
  canvas: number;
  inbox: number;
  shelf: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasResult".
 */
export interface CanvasResult {
  /**
   * Sequence of the latest entry of the command log.
   */
  seq: number;
  /**
   * For list all items, otherwise the items that the command changed.
   */
  items: CanvasItem[];
  conflicts?: CanvasConflict[];
  /**
   * With since: what others changed.
   */
  changes?: CanvasChange[];
  counts?: CanvasCounts;
  /**
   * Pass as after to read the rest. Absent when nothing follows.
   */
  next?: string;
}
/**
 * Data of the canvas.present event: a view change that is not stored.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasPresent".
 */
export interface CanvasPresent {
  action: "focus" | "enlarge" | "restore" | "overview";
  screen: string;
  /**
   * Absent to clear a focus and for the overview.
   */
  item?: CanvasItemId;
  /**
   * For the overview.
   */
  show?: boolean;
}
/**
 * The canvas preview is switched off.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "CanvasOffError".
 */
export interface CanvasOffError {
  error: string;
  code: "canvas_off";
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionOption".
 */
export interface DecisionOption {
  /**
   * Letter that the user answers with, A to T.
   */
  id: string;
  /**
   * Short name of the option.
   */
  label: string;
  /**
   * What the option means or causes. Omit without more to say.
   */
  detail?: string;
  /**
   * dec_, doc_ or art_ ID that shows the option. Omit without one.
   */
  ref?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionField".
 */
export interface DecisionField {
  /**
   * Name under which the value comes back.
   */
  id: string;
  /**
   * What the user reads beside the field.
   */
  label: string;
  /**
   * What to fill in. Omit without more to say.
   */
  detail?: string;
  /**
   * Value that the field starts with. Omit for an empty field.
   */
  value?: string;
}
/**
 * Decisions with the same key and edition are one item with one number.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionSeries".
 */
export interface DecisionSeries {
  /**
   * Stable name of the series.
   */
  key: string;
  /**
   * This run of the series, such as a date.
   */
  edition: string;
  /**
   * Heading of the series.
   */
  title: string;
  /**
   * Place in the series, counted from 1. Omit to append.
   */
  position?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "IntentRef".
 */
export interface IntentRef {
  /**
   * Where the order that you work on is written down.
   */
  ref: string;
  /**
   * Version of the order that you work on.
   */
  revision: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalAttachment".
 */
export interface ApprovalAttachment {
  /**
   * File name.
   */
  name: string;
  /**
   * SHA-256 of the file, in hex.
   */
  sha256: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "ApprovalDetail".
 */
export interface ApprovalDetail {
  /**
   * What the value is, such as Amount, IBAN or Time.
   */
  label: string;
  /**
   * The value as it is used.
   */
  value: string;
}
/**
 * Everything that an approval covers. Any change asks for a new approval.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionApproval".
 */
export interface DecisionApproval {
  /**
   * What is done after approval, such as send this mail.
   */
  action: string;
  /**
   * Account that it is done with. Omit if there is none.
   */
  account?: string;
  /**
   * Everyone who receives it. Omit if there is none.
   *
   * Items: One recipient.
   */
  recipients?: string[];
  /**
   * Subject line. Omit if there is none.
   */
  subject?: string;
  /**
   * The whole content that is approved.
   */
  text: string;
  /**
   * Every attached file. Omit if there is none.
   */
  attachments?: ApprovalAttachment[];
  /**
   * Further facts that the approval covers, in the order the user should read them, such as the amount, IBAN and time of a payment. Omit if there is none.
   *
   * @maxItems 20
   */
  details?:
    | []
    | [ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ];
}
/**
 * A question for the user that stays until it is answered or closed. Send content to look at as an artifact, never answer buttons inside a page.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionPut".
 */
export interface DecisionPut {
  /**
   * Your stable name of this decision. Sending it again changes the same decision.
   */
  key: string;
  /**
   * choice takes one option, multiple several, fields filled values, approval a yes to the content in approval, action a thing that only the user can do.
   */
  form: DecisionForm;
  /**
   * The question in one or two sentences.
   */
  question: string;
  /**
   * A short, stable name of the subject. Omit without one.
   */
  topic?: Topic;
  /**
   * The part of the user's life or work that this belongs to, such as Business or Private. You sort it yourself: use a name that the reply lists beside a topic. Omit without one.
   */
  area?: string;
  /**
   * What the user needs to know to answer. Omit without more to say.
   */
  context?: string;
  /**
   * The options to choose from. Required for choice, multiple and approval, where approval needs at least two, such as send and do not send. Optional for action. Omit for fields.
   *
   * @minItems 1
   * @maxItems 20
   */
  options?:
    | [DecisionOption]
    | [DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ];
  /**
   * The fields to fill in. Required for the form fields. Omit otherwise.
   *
   * @minItems 1
   */
  fields?: [DecisionField, ...DecisionField[]];
  /**
   * What you recommend and why. Omit without one.
   */
  recommendation?: string;
  /**
   * The ID of the one option that you recommend. The screen shows it as the main button, except for an approval. Omit unless you recommend exactly one option.
   */
  recommended?: string;
  /**
   * What the user should look at. Show content as an artifact and name it here. Omit without one.
   *
   * Items: dec_, doc_ or art_ ID.
   */
  refs?: string[];
  /**
   * When the answer is needed. It closes nothing. Omit without one.
   */
  deadline?: string;
  /**
   * True when the question cannot be answered by voice alone. Omit for false.
   */
  needs_screen?: boolean;
  series?: DecisionSeries1;
  approval?: DecisionApproval1;
  /**
   * True when you store the answer elsewhere: it counts only once you report confirmed. Omit for false.
   */
  needs_confirmation?: boolean;
  /**
   * Your version of the question. It comes back with the answer. Omit without one.
   */
  source_revision?: string;
  /**
   * Kind of question, for counting alike questions. Omit without one.
   */
  class?: string;
  intent?: IntentRef1;
  /**
   * Tells several runs of the same job apart. Omit without one.
   */
  run?: string;
  /**
   * Your name, shown with what you send. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Name of the machine you run on. Omit if it does not matter.
   */
  host?: string;
  /**
   * Name under which the answers are read. Omit to use sender.
   */
  reply_to?: string;
  /**
   * Name of the sender that started you. Omit without one.
   */
  parent?: string;
  /**
   * Name of the group of senders that you belong to. Omit without one.
   */
  group?: string;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * Omit for a single decision.
 */
export interface DecisionSeries1 {
  /**
   * Stable name of the series.
   */
  key: string;
  /**
   * This run of the series, such as a date.
   */
  edition: string;
  /**
   * Heading of the series.
   */
  title: string;
  /**
   * Place in the series, counted from 1. Omit to append.
   */
  position?: number;
}
/**
 * Required with the form approval. Omit otherwise.
 */
export interface DecisionApproval1 {
  /**
   * What is done after approval, such as send this mail.
   */
  action: string;
  /**
   * Account that it is done with. Omit if there is none.
   */
  account?: string;
  /**
   * Everyone who receives it. Omit if there is none.
   *
   * Items: One recipient.
   */
  recipients?: string[];
  /**
   * Subject line. Omit if there is none.
   */
  subject?: string;
  /**
   * The whole content that is approved.
   */
  text: string;
  /**
   * Every attached file. Omit if there is none.
   */
  attachments?: ApprovalAttachment[];
  /**
   * Further facts that the approval covers, in the order the user should read them, such as the amount, IBAN and time of a payment. Omit if there is none.
   *
   * @maxItems 20
   */
  details?:
    | []
    | [ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail, ApprovalDetail]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ]
    | [
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail,
        ApprovalDetail
      ];
}
/**
 * Omit without one.
 */
export interface IntentRef1 {
  /**
   * Where the order that you work on is written down.
   */
  ref: string;
  /**
   * Version of the order that you work on.
   */
  revision: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Decision".
 */
export interface Decision {
  id: DecisionId;
  state: DecisionState;
  /**
   * Counts the versions of the question. An answer names it.
   */
  revision: number;
  content: DecisionPut1;
  /**
   * The authenticated sender.
   */
  principal: string;
  /**
   * Of everything that an approval covers. An approving answer names it.
   */
  fingerprint?: string;
  /**
   * An agent has read an answer to this version, so it can no longer be taken back, only changed.
   */
  passed_on?: boolean;
  /**
   * The user put it off until then.
   */
  snoozed_until?: string;
  answer?: DecisionEntry;
  closed_reason?: DecisionCloseReason;
  superseded_by?: DecisionId;
  /**
   * What the sender last reported: a reply, a rejection, a failure or the wording of an answer given elsewhere.
   */
  report?: string;
  /**
   * Its number on the canvas.
   */
  number?: number;
  created_at: string;
  updated_at: string;
}
/**
 * The question as the sender last put it.
 */
export interface DecisionPut1 {
  /**
   * Your stable name of this decision. Sending it again changes the same decision.
   */
  key: string;
  /**
   * choice takes one option, multiple several, fields filled values, approval a yes to the content in approval, action a thing that only the user can do.
   */
  form: DecisionForm;
  /**
   * The question in one or two sentences.
   */
  question: string;
  /**
   * A short, stable name of the subject. Omit without one.
   */
  topic?: Topic;
  /**
   * The part of the user's life or work that this belongs to, such as Business or Private. You sort it yourself: use a name that the reply lists beside a topic. Omit without one.
   */
  area?: string;
  /**
   * What the user needs to know to answer. Omit without more to say.
   */
  context?: string;
  /**
   * The options to choose from. Required for choice, multiple and approval, where approval needs at least two, such as send and do not send. Optional for action. Omit for fields.
   *
   * @minItems 1
   * @maxItems 20
   */
  options?:
    | [DecisionOption]
    | [DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption, DecisionOption]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ]
    | [
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption,
        DecisionOption
      ];
  /**
   * The fields to fill in. Required for the form fields. Omit otherwise.
   *
   * @minItems 1
   */
  fields?: [DecisionField, ...DecisionField[]];
  /**
   * What you recommend and why. Omit without one.
   */
  recommendation?: string;
  /**
   * The ID of the one option that you recommend. The screen shows it as the main button, except for an approval. Omit unless you recommend exactly one option.
   */
  recommended?: string;
  /**
   * What the user should look at. Show content as an artifact and name it here. Omit without one.
   *
   * Items: dec_, doc_ or art_ ID.
   */
  refs?: string[];
  /**
   * When the answer is needed. It closes nothing. Omit without one.
   */
  deadline?: string;
  /**
   * True when the question cannot be answered by voice alone. Omit for false.
   */
  needs_screen?: boolean;
  series?: DecisionSeries1;
  approval?: DecisionApproval1;
  /**
   * True when you store the answer elsewhere: it counts only once you report confirmed. Omit for false.
   */
  needs_confirmation?: boolean;
  /**
   * Your version of the question. It comes back with the answer. Omit without one.
   */
  source_revision?: string;
  /**
   * Kind of question, for counting alike questions. Omit without one.
   */
  class?: string;
  intent?: IntentRef1;
  /**
   * Tells several runs of the same job apart. Omit without one.
   */
  run?: string;
  /**
   * Your name, shown with what you send. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Name of the machine you run on. Omit if it does not matter.
   */
  host?: string;
  /**
   * Name under which the answers are read. Omit to use sender.
   */
  reply_to?: string;
  /**
   * Name of the sender that started you. Omit without one.
   */
  parent?: string;
  /**
   * Name of the group of senders that you belong to. Omit without one.
   */
  group?: string;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * The current submission of the user.
 */
export interface DecisionEntry {
  /**
   * Place in the log of all decisions. Keep it to read on.
   */
  seq: number;
  decision_id: DecisionId;
  key: string;
  time: string;
  kind: "answer" | "question" | "later" | "revoke" | "reply" | "confirmed" | "rejected" | "done" | "failed" | "closed";
  revision: number;
  source_revision?: string;
  option_ids?: string[];
  values?: {
    [k: string]: string;
  };
  text?: string;
  until?: string;
  /**
   * How the user answered.
   */
  channel?: "hand" | "voice";
  /**
   * Set on entries of the user.
   */
  answered_at?: string;
  fingerprint?: string;
  /**
   * On an approval: how the user knew the content.
   */
  shown_by?: "screen" | "read_aloud";
  shown_revision?: number;
  shown_at?: string;
  /**
   * On a changed answer: seq of the earlier answer that the sender read. Nothing that was done is undone by it.
   */
  replaces?: number;
  /**
   * On a report: seq of the answer it is about.
   */
  entry?: number;
  reason?: DecisionCloseReason;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionList".
 */
export interface DecisionList {
  decisions: Decision[];
  /**
   * Pass as cursor to read the rest. Absent when nothing follows.
   */
  next?: string;
}
/**
 * A decision whose wording is close to the new one.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionSimilar".
 */
export interface DecisionSimilar {
  id: DecisionId;
  key: string;
  sender: string;
  question: string;
  state: DecisionState;
  /**
   * The words or chosen options of the answer, if it has one.
   */
  answer?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionTopic".
 */
export interface DecisionTopic {
  topic: string;
  /**
   * The area last used with this topic.
   */
  area?: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionPutResult".
 */
export interface DecisionPutResult {
  decision: Decision;
  /**
   * At most three, only on a new decision: close ones that are open or were answered in the last seven days. Nothing is merged or refused.
   */
  similar?: DecisionSimilar[];
  /**
   * What you can do about the similar ones.
   */
  hint?: string;
  /**
   * At most ten topics in use in the working folder, the closest name first.
   */
  topics: DecisionTopic[];
}
/**
 * Only the user answers.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionAnswer".
 */
export interface DecisionAnswer {
  /**
   * The version of the question that the user saw.
   */
  revision: number;
  /**
   * question asks back, later puts it off, revoke takes back the current one: an answer only while no sender has read it, a question or a later also after.
   */
  kind: "answer" | "question" | "later" | "revoke";
  /**
   * The chosen options. Omit without a choice.
   */
  option_ids?: string[];
  /**
   * The filled fields by their ID. Omit for other forms.
   */
  values?: {
    [k: string]: string;
  };
  /**
   * The words of the user. Omit without words.
   */
  text?: string;
  /**
   * With later: when to show it again. Omit to put it off without a time.
   */
  until?: string;
  /**
   * Required to approve: the fingerprint of the content that was shown.
   */
  fingerprint?: string;
  /**
   * Required on an approval: how the user knew the content. screen only when this version was open on a visible page.
   */
  shown_by?: "screen" | "read_aloud";
  /**
   * Required on an approval: the version that was shown.
   */
  shown_revision?: number;
  /**
   * Required on an approval: when it was shown.
   */
  shown_at?: string;
  /**
   * Unique value of this answer. Repeat it only to retry the same answer.
   */
  request_id: ClientRequestKey;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionReport".
 */
export interface DecisionReport {
  /**
   * The decision. Required over MCP. Omit over REST, where the path names it.
   */
  id?: DecisionId;
  /**
   * reply answers a question of the user, confirmed and rejected say whether the answer counts, done and failed how the work ended, closed that no answer is needed.
   */
  kind: "reply" | "confirmed" | "rejected" | "done" | "failed" | "closed";
  /**
   * seq of the answer that you report on. Required except with closed.
   */
  entry?: number;
  /**
   * Revision of the question that the answer names. Required except with closed.
   */
  revision?: number;
  /**
   * Your reply, the reason of a rejection or failure, or the wording of an answer given elsewhere. Omit without words.
   */
  text?: string;
  /**
   * Required with closed. Omit otherwise.
   */
  reason?: DecisionCloseReason;
  /**
   * With the reason superseded: the decision that replaces this one. Omit otherwise.
   */
  superseded_by?: DecisionId;
  /**
   * Your name, shown with what you send. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Name of the machine you run on. Omit if it does not matter.
   */
  host?: string;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionRead".
 */
export interface DecisionRead {
  /**
   * Read this one decision. Omit to read entries.
   */
  id?: DecisionId;
  /**
   * Read entries after this seq. Omit to start at the first.
   */
  after?: number;
  /**
   * Only entries of decisions that answer to this name. Omit for all.
   */
  reply_to?: string;
  /**
   * How long to wait for a new entry. Omit to return at once.
   */
  wait_seconds?: number;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionEntry".
 */
export interface DecisionEntry1 {
  /**
   * Place in the log of all decisions. Keep it to read on.
   */
  seq: number;
  decision_id: DecisionId;
  key: string;
  time: string;
  kind: "answer" | "question" | "later" | "revoke" | "reply" | "confirmed" | "rejected" | "done" | "failed" | "closed";
  revision: number;
  source_revision?: string;
  option_ids?: string[];
  values?: {
    [k: string]: string;
  };
  text?: string;
  until?: string;
  /**
   * How the user answered.
   */
  channel?: "hand" | "voice";
  /**
   * Set on entries of the user.
   */
  answered_at?: string;
  fingerprint?: string;
  /**
   * On an approval: how the user knew the content.
   */
  shown_by?: "screen" | "read_aloud";
  shown_revision?: number;
  shown_at?: string;
  /**
   * On a changed answer: seq of the earlier answer that the sender read. Nothing that was done is undone by it.
   */
  replaces?: number;
  /**
   * On a report: seq of the answer it is about.
   */
  entry?: number;
  reason?: DecisionCloseReason;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionEntries".
 */
export interface DecisionEntries {
  entries: DecisionEntry1[];
  /**
   * Pass as after to read on.
   */
  after: number;
  /**
   * More entries already exist.
   */
  more: boolean;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DecisionRefusal".
 */
export interface DecisionRefusal {
  error: string;
  decision: Decision1;
}
/**
 * The decision as it is now.
 */
export interface Decision1 {
  id: DecisionId;
  state: DecisionState;
  /**
   * Counts the versions of the question. An answer names it.
   */
  revision: number;
  content: DecisionPut1;
  /**
   * The authenticated sender.
   */
  principal: string;
  /**
   * Of everything that an approval covers. An approving answer names it.
   */
  fingerprint?: string;
  /**
   * An agent has read an answer to this version, so it can no longer be taken back, only changed.
   */
  passed_on?: boolean;
  /**
   * The user put it off until then.
   */
  snoozed_until?: string;
  answer?: DecisionEntry;
  closed_reason?: DecisionCloseReason;
  superseded_by?: DecisionId;
  /**
   * What the sender last reported: a reply, a rejection, a failure or the wording of an answer given elsewhere.
   */
  report?: string;
  /**
   * Its number on the canvas.
   */
  number?: number;
  created_at: string;
  updated_at: string;
}
/**
 * A sheet of a series that belongs to the working folder, not to a conversation.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DocumentPut".
 */
export interface DocumentPut {
  /**
   * Stable name of the series, such as morning-brief.
   */
  series: string;
  /**
   * This issue of the series, such as a date. A newer issue replaces the older one.
   */
  edition: string;
  /**
   * Short heading.
   */
  title: string;
  /**
   * Markdown text.
   */
  text: string;
  /**
   * Decisions that the text is about. They show with their state, so do not copy their questions. Omit without one.
   *
   * Items: A decision key or a dec_ ID.
   */
  refs?: string[];
  /**
   * A short, stable name of the subject. Omit without one.
   */
  topic?: Topic;
  /**
   * Your name, shown with what you send. Omit to use the name of your credential.
   */
  sender?: string;
  /**
   * Name of the machine you run on. Omit if it does not matter.
   */
  host?: string;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "DocumentFinish".
 */
export interface DocumentFinish {
  /**
   * The document. Omit over REST, where the path names it.
   */
  id?: DocumentId;
  /**
   * Series of the document.
   */
  series: string;
  /**
   * Issue that is done. A newer issue stays.
   */
  edition: string;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "Document".
 */
export interface Document {
  id: DocumentId;
  series: string;
  edition: string;
  state: DocumentState;
  revision: number;
  title: string;
  text: string;
  refs: string[];
  topic?: Topic;
  sender: string;
  /**
   * Its number on the canvas.
   */
  number?: number;
  created_at: string;
  updated_at: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SessionReport".
 */
export interface SessionReport {
  /**
   * Your name.
   */
  sender: string;
  /**
   * Name of the machine you run on. Omit if it does not matter.
   */
  host?: string;
  /**
   * Name under which the answers are read. Omit to use sender.
   */
  reply_to?: string;
  /**
   * Name of the sender that started you. Omit without one.
   */
  parent?: string;
  /**
   * Name of the group of senders that you belong to. Omit without one.
   */
  group?: string;
  /**
   * Tells several runs of the same job apart. Omit without one.
   */
  run?: string;
  intent?: IntentRef2;
  /**
   * One sentence about what you are doing.
   */
  status: string;
  /**
   * Seconds after which the sentence no longer counts. Omit to keep it until the next report.
   */
  expires_in?: number;
  /**
   * Unique value of this call. Repeat it only to retry the same call. Omit without retries.
   */
  request_id?: ClientRequestKey;
}
/**
 * Omit without one.
 */
export interface IntentRef2 {
  /**
   * Where the order that you work on is written down.
   */
  ref: string;
  /**
   * Version of the order that you work on.
   */
  revision: number;
}
/**
 * A sender and the last state it reported.
 *
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SenderState".
 */
export interface SenderState {
  name: string;
  host?: string;
  /**
   * The authenticated sender.
   */
  principal: string;
  reply_to?: string;
  parent?: string;
  group?: string;
  run?: string;
  intent?: IntentRef;
  status?: string;
  status_at?: string;
  status_expires_at?: string;
  first_seen: string;
  last_seen: string;
}
/**
 * This interface was referenced by `RuntimeContracts`'s JSON-Schema
 * via the `definition` "SenderList".
 */
export interface SenderList {
  sessions: SenderState[];
  /**
   * Pass as cursor to read the rest. Absent when nothing follows.
   */
  next?: string;
}
