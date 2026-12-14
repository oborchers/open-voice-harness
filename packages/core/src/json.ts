import type { JsonValue } from './contracts';

export function jsonObject(value: unknown): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: JsonValue })
    : {};
}
