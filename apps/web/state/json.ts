export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export function list(value: unknown): Fields[] {
  return Array.isArray(value) ? value.map(fields) : [];
}
