import type { JsonValue } from '@ovh/core/contracts';

/** Input of the `status` tool with only the fields in use. */
export function statusArgs(
  id: string | null,
  extra: Record<string, JsonValue> = {},
): Record<string, JsonValue> {
  return { ...(id === null ? {} : { id }), ...extra };
}

/** Input of the `answer` tool with only the fields in use. */
export function answerArgs(
  id: string,
  extra: Record<string, JsonValue> = {},
): Record<string, JsonValue> {
  return { id, ...extra };
}
