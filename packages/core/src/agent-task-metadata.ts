import type { BuiltinUsage, JsonValue } from './contracts';
export function taskMetadata(value: { [key: string]: JsonValue }) {
  return {
    ...(typeof value['taskGeneration'] === 'number'
      ? { taskGeneration: value['taskGeneration'] }
      : {}),
    ...(value['rejectionCode'] === 'queue_capacity'
      ? { rejectionCode: 'queue_capacity' as const }
      : {}),
  };
}

export function usageData(value: JsonValue): { usage?: BuiltinUsage } {
  const usage = (value && typeof value === 'object' && !Array.isArray(value) ? value : {})['usage'];
  return usage ? { usage: structuredClone(usage) as unknown as BuiltinUsage } : {};
}

export function usageFields(value: { usage?: BuiltinUsage }): {
  usage?: { [key: string]: JsonValue };
} {
  return value.usage ? { usage: { ...value.usage } } : {};
}
