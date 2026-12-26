/* Generated from schemas/runtime.json. Do not edit. */

/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "JsonValue".
 */
export type JsonValue =
  | (string | number | boolean | null)
  | JsonValue[]
  | {
      [k: string]: JsonValue;
    };

export interface HttpsJsonSchemaOrgOvhLiveProviders {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GptConnectionOptions".
 */
export interface GptConnectionOptions {
  backendModel?: string;
  backendEffort?: "provider-default" | "none" | "low" | "medium" | "high" | "xhigh" | "max";
  speechEagerness?: "low" | "medium" | "high";
  wakeThreshold?: number;
  delegation?: "responses" | "client";
  /**
   * Client pending-confirmation lifetime in seconds. Zero disables it (default).
   */
  confirmationTimeoutSeconds?: number;
  provider?: GptLiveOptions;
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GptLiveOptions".
 */
export interface GptLiveOptions {
  store?: boolean;
  safety_identifier?: string;
  acknowledgement_delay_ms?: number;
  functionStrict?: boolean;
  responses?: GptResponsesOptions;
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GptResponsesOptions".
 */
export interface GptResponsesOptions {
  parallel_tool_calls?: boolean;
  max_output_tokens?: number;
  service_tier?: "auto" | "default" | "fast_tier_temp_pilot" | "flex" | "priority" | "ultrafast";
  reasoning?: {
    effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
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
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GptSessionUpdate".
 */
export interface GptSessionUpdate {
  type: "session.update";
  event_id: string;
  session: {
    delegation: {
      type: "responses";
      responses: {
        [k: string]: unknown;
      } & {
        model?: string;
        tools?: JsonValue[];
        reasoning?: {
          effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
          summary?: "auto" | "concise" | "detailed";
        };
      };
    };
  };
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GeminiInteractionRequest".
 */
export interface GeminiInteractionRequest {
  model: string;
  store: false;
  system_instruction?: string;
  generation_config?: {
    speech_config?: {
      voice?: string;
      language?: string;
    }[];
    audio_config?: {
      start_of_speech_sensitivity?: "low" | "high";
      end_of_speech_sensitivity?: "low" | "high";
      prefix_padding_ms?: number;
      silence_duration_ms?: number;
    };
  };
  tools?: JsonValue[];
  input?: JsonValue[];
  input_mode?: "silent";
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GeminiInput".
 */
export interface GeminiInput {
  event_type: "input";
  content: {
    type: "text";
    text: string;
  }[];
  mode?: "queue" | "silent";
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GeminiFunctionResult".
 */
export interface GeminiFunctionResult {
  event_type: "function_result";
  call_id: string;
  name: string;
  is_error: boolean;
  result: JsonValue;
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GeminiToolUpdate".
 */
export interface GeminiToolUpdate {
  event_type: "interaction.update";
  tools: JsonValue[];
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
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
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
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
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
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
