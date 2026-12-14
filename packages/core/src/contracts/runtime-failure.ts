import type { RuntimeFailure } from './generated';

export function runtimeErrorClass(error: unknown): RuntimeFailure['errorClass'] {
  if (!(error instanceof Error)) return 'unknown';
  if (error.name === 'SQLiteError')
    return /^(?:no such (?:table|column|index):|table .* has no column named )/.test(error.message)
      ? 'schema'
      : 'database';
  if (error instanceof TypeError) return 'type_error';
  if (error instanceof SyntaxError) return 'syntax_error';
  return 'exception';
}
