import type { BuiltinUsage, JsonValue, Task } from './contracts';
export function taskMetadata(value: Task['data']) {
  return {
    ...(typeof value['taskGeneration'] === 'number'
      ? { taskGeneration: value['taskGeneration'] }
      : {}),
    ...(value['rejectionCode'] === 'queue_capacity'
      ? { rejectionCode: 'queue_capacity' as const }
      : {}),
  };
}

export function usageData(value: Task['data']): { usage?: BuiltinUsage } {
  const usage = value['usage'];
  return usage ? { usage: structuredClone(usage) as unknown as BuiltinUsage } : {};
}

export function usageFields(value: { usage?: BuiltinUsage }): {
  usage?: { [key: string]: JsonValue };
} {
  return value.usage ? { usage: { ...value.usage } } : {};
}
