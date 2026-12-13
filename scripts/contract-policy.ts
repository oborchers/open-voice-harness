interface OperationDeprecation {
  deprecated?: boolean;
  'x-sunset'?: string;
}

interface OpenApiOperations {
  paths: Record<string, Record<string, OperationDeprecation>>;
}

function validUtcDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function operationDeprecation(
  { deprecated, 'x-sunset': sunset }: OperationDeprecation,
  operation: string,
): OperationDeprecation {
  if (deprecated && sunset === undefined)
    throw new Error(`${operation}: deprecated operations require x-sunset`);
  if (sunset !== undefined && !validUtcDate(sunset))
    throw new Error(`${operation}: x-sunset must be a valid UTC date in YYYY-MM-DD format`);
  return {
    ...(deprecated === undefined ? {} : { deprecated }),
    ...(sunset === undefined ? {} : { 'x-sunset': sunset }),
  };
}

export function assertOperationRemovals(base: string, candidate: string, today: string): void {
  const previous = JSON.parse(base) as OpenApiOperations;
  const current = JSON.parse(candidate) as OpenApiOperations;
  for (const [path, methods] of Object.entries(previous.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      const sunset = operation['x-sunset'];
      if (sunset && sunset > today && !current.paths[path]?.[method])
        throw new Error(
          `${method.toUpperCase()} ${path}: operation removed before x-sunset ${sunset}`,
        );
    }
  }
}

export function oasdiffExceptions(source: string, today: string): string {
  const active: string[] = [];
  for (const [index, raw] of source.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const location = `oasdiff exceptions line ${index + 1}`;
    const fields = /^([A-Z][A-Z0-9]*-[1-9]\d*)\s+(\d{4}-\d{2}-\d{2})\s+(\S.*)$/.exec(line);
    if (!fields) throw new Error(`${location}: expected ticket ID, UTC expiry date and message`);
    const ticket = fields[1]!;
    const date = fields[2]!;
    if (!validUtcDate(date)) throw new Error(`${location}: invalid expiry date for ${ticket}`);
    if (date < today) throw new Error(`${location}: exception for ${ticket} expired on ${date}`);
    active.push(fields[3]!);
  }
  return active.map((message) => message + '\n').join('');
}
