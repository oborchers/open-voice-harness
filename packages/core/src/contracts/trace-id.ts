const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const identified = /^[a-z]+_([0-9A-HJKMNP-TV-Z]{26})$/;

/**
 * The OpenTelemetry trace ID of one piece of work, computed from its own ID. The exporter and
 * the server that gets the work then name the same trace, also after a restart.
 */
export function operationTraceId(id: string): string | undefined {
  const ulid = identified.exec(id)?.[1];
  if (!ulid) return;
  let value = 0n;
  for (const character of ulid) value = value * 32n + BigInt(alphabet.indexOf(character));
  const hex = BigInt.asUintN(128, value).toString(16).padStart(32, '0');
  return /[1-9a-f]/.test(hex) ? hex : undefined;
}
