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
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GptAudioFormat".
 */
export type GptAudioFormat = "pcm24" | "pcm16" | "pcmu" | "pcma";
/**
 * @minItems 1
 * @maxItems 64
 *
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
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

export interface HttpsJsonSchemaOrgOvhLiveProviders {
  [k: string]: unknown;
}
/**
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
 * via the `definition` "GptConnectionOptions".
 */
export interface GptConnectionOptions {
  backendModel?: string;
  audioFormat?: GptAudioFormat;
  wakeThreshold?: number;
  delegation?: "responses" | "client" | "decisions";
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
 * This interface was referenced by `HttpsJsonSchemaOrgOvhLiveProviders`'s JSON-Schema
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
