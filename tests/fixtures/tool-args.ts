import type { JsonValue } from '@ovh/core/contracts';

/** Complete input of the `status` tool. Every field is required, null when unused. */
export function statusArgs(id: string | null, extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
  return { id, view: null, offset: null, length: null, topic: null, cursor: null, ...extra };
}

/** Complete input of the `answer` tool. Every field is required, null when unused. */
export function answerArgs(id: string, extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
  return { id, text: null, option_id: null, scope: null, decline: null, content_json: null, ...extra };
}
